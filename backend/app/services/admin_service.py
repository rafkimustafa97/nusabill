"""Admin user management, CS customer directory search, and read-only audit log services."""

from datetime import datetime, timezone
import math
from typing import Any
import uuid

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.clock import clock
from app.core.errors import AppError
from app.models.billing import AuditLog
from app.models.enums import UserRole, UserStatus
from app.models.user import User
from app.schemas.admin import (
    AdminUserListResponse,
    AdminUserResponse,
    AdminUserUpdateRequest,
    AuditLogListResponse,
    AuditLogResponse,
    CustomerSummaryListResponse,
    CustomerSummaryResponse,
)
from app.services.auth_service import _revoke_all_active_refresh_tokens
from app.services.wallet_service import ensure_user_wallet


def _as_utc(dt: datetime) -> datetime:
    """Normalize naive or aware datetime to UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _escape_like(term: str) -> str:
    """Escape SQL LIKE/ILIKE wildcard characters (`\\`, `%`, `_`)."""
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _validate_pagination(page: int, page_size: int) -> None:
    """Enforce SPEC Section 1 pagination bounds (`page >= 1`, `1 <= page_size <= 100`)."""
    if page < 1:
        raise AppError(
            code="VALIDATION_ERROR",
            message="page must be greater than or equal to 1.",
            status_code=422,
            details={"field": "page"},
        )
    if page_size < 1 or page_size > 100:
        raise AppError(
            code="VALIDATION_ERROR",
            message="page_size must be between 1 and 100.",
            status_code=422,
            details={"field": "page_size"},
        )


def _build_user_search_filter(q: str | None) -> Any | None:
    """Build safe case-insensitive substring predicate over `email` and `full_name`."""
    if q is None or not q.strip():
        return None
    cleaned = q.strip()
    if len(cleaned) > 150:
        raise AppError(
            code="VALIDATION_ERROR",
            message="Search query `q` must not exceed 150 characters.",
            status_code=422,
            details={"field": "q"},
        )
    pattern = f"%{_escape_like(cleaned)}%"
    return or_(
        User.email.ilike(pattern, escape="\\"),
        User.full_name.ilike(pattern, escape="\\"),
    )


def _user_audit_snapshot(user: User) -> dict[str, Any]:
    """Build sanitized JSON snapshot of user account state for `audit_logs` (no credentials)."""
    return {
        "email": user.email,
        "full_name": user.full_name,
        "role": user.role.value,
        "status": user.status.value,
    }


def list_admin_users(
    db: Session,
    *,
    role: UserRole | None = None,
    status: UserStatus | None = None,
    q: str | None = None,
    page: int = 1,
    page_size: int = 20,
) -> AdminUserListResponse:
    """Return paginated list of users for ADMIN filtered by role, status, and search query."""
    _validate_pagination(page, page_size)

    filters = []
    if role is not None:
        filters.append(User.role == role)
    if status is not None:
        filters.append(User.status == status)

    search_pred = _build_user_search_filter(q)
    if search_pred is not None:
        filters.append(search_pred)

    total = int(db.scalar(select(func.count(User.id)).where(*filters)) or 0)
    total_pages = math.ceil(total / page_size) if total > 0 else 0

    rows = list(
        db.scalars(
            select(User)
            .where(*filters)
            .order_by(User.created_at.desc(), User.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
    )

    return AdminUserListResponse(
        items=[AdminUserResponse.model_validate(row) for row in rows],
        page=page,
        page_size=page_size,
        total=total,
        total_pages=total_pages,
    )


def search_customers_for_staff(
    db: Session,
    *,
    q: str | None = None,
    status: UserStatus | None = None,
    page: int = 1,
    page_size: int = 20,
) -> CustomerSummaryListResponse:
    """Return paginated `CUSTOMER`-only directory for CS and ADMIN (`SPEC.md` Section 2)."""
    _validate_pagination(page, page_size)

    filters = [User.role == UserRole.CUSTOMER]
    if status is not None:
        filters.append(User.status == status)

    search_pred = _build_user_search_filter(q)
    if search_pred is not None:
        filters.append(search_pred)

    total = int(db.scalar(select(func.count(User.id)).where(*filters)) or 0)
    total_pages = math.ceil(total / page_size) if total > 0 else 0

    rows = list(
        db.scalars(
            select(User)
            .where(*filters)
            .order_by(User.created_at.desc(), User.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
    )

    return CustomerSummaryListResponse(
        items=[CustomerSummaryResponse.model_validate(row) for row in rows],
        page=page,
        page_size=page_size,
        total=total,
        total_pages=total_pages,
    )


def update_admin_user(
    db: Session,
    *,
    admin_user: User,
    target_user_id: uuid.UUID,
    payload: AdminUserUpdateRequest,
) -> AdminUserResponse:
    """Update a user's `role` and/or `status`, enforce self-protection, and write `USER_UPDATE`."""
    target_user = db.scalar(
        select(User).where(User.id == target_user_id).with_for_update()
    )
    if target_user is None:
        raise AppError(
            code="NOT_FOUND",
            message="User not found.",
            status_code=404,
        )

    # SPEC Section 2 & ADR-013: Admin cannot downgrade or suspend their own account
    if target_user.id == admin_user.id:
        if payload.role is not None and payload.role != UserRole.ADMIN:
            raise AppError(
                code="FORBIDDEN",
                message="Admin cannot downgrade their own role.",
                status_code=403,
                details={
                    "user_id": str(admin_user.id),
                    "requested_role": payload.role.value,
                },
            )
        if payload.status is not None and payload.status != UserStatus.ACTIVE:
            raise AppError(
                code="FORBIDDEN",
                message="Admin cannot suspend their own account.",
                status_code=403,
                details={
                    "user_id": str(admin_user.id),
                    "requested_status": payload.status.value,
                },
            )

    before_snapshot = _user_audit_snapshot(target_user)
    was_suspended = target_user.status == UserStatus.SUSPENDED
    new_role = payload.role if payload.role is not None else target_user.role
    new_status = payload.status if payload.status is not None else target_user.status

    # Idempotent no-op: do not write spurious duplicate audit_logs when state does not change
    if new_role == target_user.role and new_status == target_user.status:
        return AdminUserResponse.model_validate(target_user)

    now = clock.now()
    target_user.role = new_role
    target_user.status = new_status
    target_user.updated_at = now

    if new_status == UserStatus.SUSPENDED:
        _revoke_all_active_refresh_tokens(db, target_user.id, now)
    elif was_suspended and new_status == UserStatus.ACTIVE:
        target_user.failed_login_count = 0
        target_user.locked_until = None

    if new_role == UserRole.CUSTOMER:
        ensure_user_wallet(db, target_user.id)

    db.add(
        AuditLog(
            actor_id=admin_user.id,
            action="USER_UPDATE",
            entity_type="USER",
            entity_id=str(target_user.id),
            before_payload=before_snapshot,
            after_payload=_user_audit_snapshot(target_user),
            created_at=now,
        )
    )

    db.commit()
    db.refresh(target_user)
    return AdminUserResponse.model_validate(target_user)


def list_audit_logs(
    db: Session,
    *,
    actor_id: uuid.UUID | None = None,
    action: str | None = None,
    entity_type: str | None = None,
    entity_id: str | None = None,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    page: int = 1,
    page_size: int = 20,
) -> AuditLogListResponse:
    """Return deterministically paginated immutable audit logs for ADMIN (`BR-10`)."""
    _validate_pagination(page, page_size)

    from_utc = _as_utc(date_from) if date_from is not None else None
    to_utc = _as_utc(date_to) if date_to is not None else None
    if from_utc is not None and to_utc is not None and from_utc > to_utc:
        raise AppError(
            code="VALIDATION_ERROR",
            message="date_from cannot be later than date_to.",
            status_code=422,
            details={
                "date_from": from_utc.isoformat(),
                "date_to": to_utc.isoformat(),
            },
        )

    filters = []
    if actor_id is not None:
        filters.append(AuditLog.actor_id == actor_id)
    if action is not None and action.strip():
        filters.append(func.upper(AuditLog.action) == action.strip().upper())
    if entity_type is not None and entity_type.strip():
        filters.append(func.upper(AuditLog.entity_type) == entity_type.strip().upper())
    if entity_id is not None and entity_id.strip():
        filters.append(AuditLog.entity_id == entity_id.strip())
    if from_utc is not None:
        filters.append(AuditLog.created_at >= from_utc)
    if to_utc is not None:
        filters.append(AuditLog.created_at <= to_utc)

    total = int(db.scalar(select(func.count(AuditLog.id)).where(*filters)) or 0)
    total_pages = math.ceil(total / page_size) if total > 0 else 0

    rows = list(
        db.scalars(
            select(AuditLog)
            .where(*filters)
            .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
    )

    return AuditLogListResponse(
        items=[AuditLogResponse.model_validate(row) for row in rows],
        page=page,
        page_size=page_size,
        total=total,
        total_pages=total_pages,
    )
