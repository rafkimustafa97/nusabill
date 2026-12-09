"""Argon2 password hashing, clock-aware JWT access tokens, and refresh token hashing."""

from datetime import datetime, timedelta, timezone
import hashlib
import secrets
from typing import Any
import uuid

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
import jwt

from app.core.clock import clock
from app.core.config import get_settings
from app.core.errors import AppError
from app.models.enums import UserRole


ACCESS_TOKEN_EXPIRE_MINUTES = 15
REFRESH_TOKEN_EXPIRE_DAYS = 7
LOGIN_MAX_FAILED_ATTEMPTS = 5
LOGIN_LOCKOUT_MINUTES = 15
JWT_ALGORITHM = "HS256"

_password_hasher = PasswordHasher()

# Precomputed Argon2id hash used when email does not exist to prevent timing enumeration.
DUMMY_PASSWORD_HASH = _password_hasher.hash("NusaBillDummyTimingGuard123")


def hash_password(plain_password: str) -> str:
    """Hash a plaintext password using Argon2id."""
    return _password_hasher.hash(plain_password)


def verify_password(plain_password: str, password_hash: str) -> bool:
    """Verify plaintext password against an Argon2 hash in constant-time fashion."""
    try:
        return _password_hasher.verify(password_hash, plain_password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def verify_dummy_password(plain_password: str) -> None:
    """Run Argon2 verification against a dummy hash to equalize response latency."""
    verify_password(plain_password, DUMMY_PASSWORD_HASH)


def generate_refresh_token() -> tuple[str, str]:
    """Generate a high-entropy opaque refresh token and its SHA-256 hex digest."""
    raw_token = secrets.token_urlsafe(48)
    return raw_token, hash_refresh_token(raw_token)


def hash_refresh_token(raw_token: str) -> str:
    """Compute deterministic SHA-256 hex digest of a raw refresh token."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def create_access_token(user_id: uuid.UUID, role: UserRole) -> tuple[str, datetime]:
    """Issue a 15-minute HS256 JWT access token anchored to `clock.now()`."""
    settings = get_settings()
    issued_at = clock.now()
    expires_at = issued_at + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)

    payload: dict[str, Any] = {
        "sub": str(user_id),
        "role": role.value,
        "type": "access",
        "jti": str(uuid.uuid4()),
        "iat": int(issued_at.timestamp()),
        "exp": int(expires_at.timestamp()),
    }
    encoded = jwt.encode(payload, settings.jwt_secret, algorithm=JWT_ALGORITHM)
    return encoded, expires_at


def decode_access_token(token: str) -> dict[str, Any]:
    """Decode and validate an access token against `clock.now()` (clock-shift aware)."""
    settings = get_settings()
    try:
        payload = jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=[JWT_ALGORITHM],
            options={
                "verify_exp": False,
                "verify_iat": False,
                "verify_nbf": False,
                "require": ["sub", "role", "type", "exp", "iat"],
            },
        )
    except jwt.PyJWTError as exc:
        raise AppError(
            code="UNAUTHORIZED",
            message="Invalid or malformed access token.",
            status_code=401,
        ) from exc

    if payload.get("type") != "access":
        raise AppError(
            code="UNAUTHORIZED",
            message="Invalid token type.",
            status_code=401,
        )

    now_utc = clock.now()
    iat_raw = payload.get("iat")
    if not isinstance(iat_raw, (int, float)) or datetime.fromtimestamp(
        iat_raw, tz=timezone.utc
    ) > now_utc + timedelta(seconds=5):
        raise AppError(
            code="UNAUTHORIZED",
            message="Access token issued-at claim is in the future.",
            status_code=401,
        )

    exp_raw = payload.get("exp")
    if not isinstance(exp_raw, (int, float)):
        raise AppError(
            code="UNAUTHORIZED",
            message="Access token missing valid expiration claim.",
            status_code=401,
        )

    expires_at = datetime.fromtimestamp(exp_raw, tz=timezone.utc)
    if expires_at <= now_utc:
        raise AppError(
            code="UNAUTHORIZED",
            message="Access token has expired.",
            status_code=401,
        )

    return payload
