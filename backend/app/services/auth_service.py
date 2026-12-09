"""Authentication and session lifecycle business logic (docs/SPEC.md & ADR-006)."""

from datetime import datetime, timedelta, timezone
import uuid

from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.clock import clock
from app.core.errors import AppError
from app.core.security import (
    ACCESS_TOKEN_EXPIRE_MINUTES,
    LOGIN_LOCKOUT_MINUTES,
    LOGIN_MAX_FAILED_ATTEMPTS,
    REFRESH_TOKEN_EXPIRE_DAYS,
    create_access_token,
    generate_refresh_token,
    hash_password,
    hash_refresh_token,
    verify_dummy_password,
    verify_password,
)
from app.models.billing import AuditLog
from app.models.enums import UserRole, UserStatus
from app.models.user import RefreshToken, User
from app.models.wallet import Wallet
from app.schemas.auth import (
    ChangePasswordRequest,
    LoginRequest,
    RegisterRequest,
    TokenPairResponse,
)

INVALID_CREDENTIALS_MESSAGE = "Invalid email or password."


def _as_utc(dt: datetime) -> datetime:
    """Normalize timezone-naive or aware datetime to UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _revoke_all_active_refresh_tokens(db: Session, user_id: uuid.UUID, now: datetime) -> None:
    """Revoke every unrevoked refresh token belonging to `user_id`."""
    db.execute(
        update(RefreshToken)
        .where(
            RefreshToken.user_id == user_id,
            RefreshToken.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )


def register_customer(db: Session, payload: RegisterRequest) -> User:
    """Create a new CUSTOMER user and zero-balance wallet atomically."""
    now = clock.now()
    existing = db.scalar(
        select(User.id).where(func.lower(User.email) == payload.email)
    )
    if existing is not None:
        raise AppError(
            code="CONFLICT",
            message="Email is already registered.",
            status_code=409,
            details={"field": "email"},
        )

    user = User(
        email=payload.email,
        password_hash=hash_password(payload.password),
        full_name=payload.full_name,
        role=UserRole.CUSTOMER,
        status=UserStatus.ACTIVE,
        failed_login_count=0,
        locked_until=None,
        created_at=now,
        updated_at=now,
    )
    db.add(user)

    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise AppError(
            code="CONFLICT",
            message="Email is already registered.",
            status_code=409,
            details={"field": "email"},
        ) from exc

    wallet = Wallet(
        user_id=user.id,
        balance=0,
        created_at=now,
        updated_at=now,
    )
    db.add(wallet)
    db.commit()
    db.refresh(user)
    return user


def authenticate_user(db: Session, payload: LoginRequest) -> TokenPairResponse:
    """Verify credentials with row-level lockout tracking (BR-08) and issue token pair."""
    now = clock.now()
    user = db.scalar(
        select(User)
        .where(func.lower(User.email) == payload.email)
        .with_for_update()
    )

    if user is None:
        verify_dummy_password(payload.password)
        raise AppError(
            code="AUTH_INVALID_CREDENTIALS",
            message=INVALID_CREDENTIALS_MESSAGE,
            status_code=401,
        )

    # Check active lockout window before password check so locked accounts cannot be brute-forced
    if user.locked_until is not None:
        locked_until_utc = _as_utc(user.locked_until)
        if locked_until_utc > now:
            raise AppError(
                code="AUTH_LOCKED",
                message="Account is temporarily locked due to too many failed login attempts.",
                status_code=423,
                details={"locked_until": locked_until_utc.isoformat()},
            )
        # Previous lockout window has elapsed; reset penalty state before evaluating attempt
        user.locked_until = None
        user.failed_login_count = 0

    if not verify_password(payload.password, user.password_hash):
        user.failed_login_count += 1
        user.updated_at = now
        if user.failed_login_count >= LOGIN_MAX_FAILED_ATTEMPTS:
            lock_until = now + timedelta(minutes=LOGIN_LOCKOUT_MINUTES)
            user.locked_until = lock_until
            db.commit()
            raise AppError(
                code="AUTH_LOCKED",
                message="Account is temporarily locked due to too many failed login attempts.",
                status_code=423,
                details={"locked_until": lock_until.isoformat()},
            )

        db.commit()
        raise AppError(
            code="AUTH_INVALID_CREDENTIALS",
            message=INVALID_CREDENTIALS_MESSAGE,
            status_code=401,
        )

    if user.status != UserStatus.ACTIVE:
        raise AppError(
            code="FORBIDDEN",
            message="User account is suspended.",
            status_code=403,
        )

    # Successful login resets failure counter and lockout state (BR-08)
    user.failed_login_count = 0
    user.locked_until = None
    user.updated_at = now

    access_token, _ = create_access_token(user.id, user.role)
    raw_refresh, refresh_hash = generate_refresh_token()
    refresh_row = RefreshToken(
        user_id=user.id,
        token_hash=refresh_hash,
        expires_at=now + timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS),
        revoked_at=None,
        replaced_by_id=None,
        created_at=now,
    )
    db.add(refresh_row)

    # BR-10: Record admin login in immutable audit log
    if user.role == UserRole.ADMIN:
        db.add(
            AuditLog(
                actor_id=user.id,
                action="ADMIN_LOGIN",
                entity_type="USER",
                entity_id=str(user.id),
                before_payload=None,
                after_payload={"email": user.email, "role": user.role.value},
                created_at=now,
            )
        )

    db.commit()
    return TokenPairResponse(
        access_token=access_token,
        refresh_token=raw_refresh,
        expires_in=ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    )


def rotate_refresh_token(db: Session, raw_refresh_token: str) -> TokenPairResponse:
    """Validate and rotate a refresh token, detecting replay of already-rotated tokens."""
    now = clock.now()
    token_hash = hash_refresh_token(raw_refresh_token.strip())

    stored = db.scalar(
        select(RefreshToken)
        .where(RefreshToken.token_hash == token_hash)
        .with_for_update()
    )
    if stored is None:
        raise AppError(
            code="UNAUTHORIZED",
            message="Invalid refresh token.",
            status_code=401,
        )

    # Replay detection: token was already rotated into a successor token
    if stored.replaced_by_id is not None:
        _revoke_all_active_refresh_tokens(db, stored.user_id, now)
        db.commit()
        raise AppError(
            code="UNAUTHORIZED",
            message="Refresh token has already been rotated; all active sessions revoked.",
            status_code=401,
        )

    if stored.revoked_at is not None:
        raise AppError(
            code="UNAUTHORIZED",
            message="Refresh token has been revoked.",
            status_code=401,
        )

    if _as_utc(stored.expires_at) <= now:
        raise AppError(
            code="UNAUTHORIZED",
            message="Refresh token has expired.",
            status_code=401,
        )

    user = db.get(User, stored.user_id)
    if user is None:
        raise AppError(
            code="UNAUTHORIZED",
            message="User associated with refresh token was not found.",
            status_code=401,
        )

    if user.status != UserStatus.ACTIVE:
        raise AppError(
            code="FORBIDDEN",
            message="User account is suspended.",
            status_code=403,
        )

    new_raw_refresh, new_refresh_hash = generate_refresh_token()
    new_refresh_row = RefreshToken(
        user_id=user.id,
        token_hash=new_refresh_hash,
        expires_at=now + timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS),
        revoked_at=None,
        replaced_by_id=None,
        created_at=now,
    )
    db.add(new_refresh_row)
    db.flush()

    stored.revoked_at = now
    stored.replaced_by_id = new_refresh_row.id

    access_token, _ = create_access_token(user.id, user.role)
    db.commit()

    return TokenPairResponse(
        access_token=access_token,
        refresh_token=new_raw_refresh,
        expires_in=ACCESS_TOKEN_EXPIRE_MINUTES * 60,
    )


def revoke_refresh_token(db: Session, raw_refresh_token: str) -> None:
    """Revoke a refresh token on logout (idempotent if already revoked or unknown)."""
    now = clock.now()
    token_hash = hash_refresh_token(raw_refresh_token.strip())
    stored = db.scalar(
        select(RefreshToken)
        .where(RefreshToken.token_hash == token_hash)
        .with_for_update()
    )
    if stored is not None and stored.revoked_at is None:
        stored.revoked_at = now
        db.commit()


def change_user_password(
    db: Session,
    current_user: User,
    payload: ChangePasswordRequest,
) -> None:
    """Verify current password, update Argon2 hash, and revoke all active refresh tokens."""
    if not verify_password(payload.current_password, current_user.password_hash):
        raise AppError(
            code="AUTH_INVALID_CREDENTIALS",
            message="Current password is incorrect.",
            status_code=401,
        )

    now = clock.now()
    current_user.password_hash = hash_password(payload.new_password)
    current_user.updated_at = now
    _revoke_all_active_refresh_tokens(db, current_user.id, now)
    db.commit()
