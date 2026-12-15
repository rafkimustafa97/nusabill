"""Admin user management, read-only audit log, and CS customer search endpoints (Phase 9)."""

from datetime import datetime
import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.deps import require_role
from app.models.enums import UserRole, UserStatus
from app.models.user import User
from app.schemas.admin import (
    AdminUserListResponse,
    AdminUserResponse,
    AdminUserUpdateRequest,
    AuditLogListResponse,
    CustomerSummaryListResponse,
)
from app.services.admin_service import (
    list_admin_users,
    list_audit_logs,
    search_customers_for_staff,
    update_admin_user,
)

router = APIRouter(tags=["admin & audit"])


@router.get(
    "/admin/users",
    response_model=AdminUserListResponse,
)
def get_admin_users(
    role: UserRole | None = Query(default=None),
    status_filter: UserStatus | None = Query(default=None, alias="status"),
    q: str | None = Query(default=None, max_length=150),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    _admin_user: User = Depends(require_role(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> AdminUserListResponse:
    """List paginated users with role, status, and search filters (ADMIN only)."""
    return list_admin_users(
        db,
        role=role,
        status=status_filter,
        q=q,
        page=page,
        page_size=page_size,
    )


@router.patch(
    "/admin/users/{user_id}",
    response_model=AdminUserResponse,
)
def patch_admin_user(
    user_id: uuid.UUID,
    payload: AdminUserUpdateRequest,
    admin_user: User = Depends(require_role(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> AdminUserResponse:
    """Update a user's role or status, forbidding self-demotion and self-suspension (ADMIN only)."""
    return update_admin_user(
        db,
        admin_user=admin_user,
        target_user_id=user_id,
        payload=payload,
    )


@router.get(
    "/admin/audit-logs",
    response_model=AuditLogListResponse,
)
def get_admin_audit_logs(
    actor_id: uuid.UUID | None = Query(default=None),
    action: str | None = Query(default=None),
    entity_type: str | None = Query(default=None),
    entity_id: str | None = Query(default=None),
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    _admin_user: User = Depends(require_role(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> AuditLogListResponse:
    """Read immutable audit trail filtered by actor, action, entity, and date range (ADMIN only)."""
    return list_audit_logs(
        db,
        actor_id=actor_id,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        date_from=date_from,
        date_to=date_to,
        page=page,
        page_size=page_size,
    )


@router.get(
    "/customers",
    response_model=CustomerSummaryListResponse,
)
def get_customers_for_staff(
    q: str | None = Query(default=None, max_length=150),
    status_filter: UserStatus | None = Query(default=None, alias="status"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    _staff_user: User = Depends(require_role(UserRole.CS, UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> CustomerSummaryListResponse:
    """Search customer directory by email or full name (CS and ADMIN only)."""
    return search_customers_for_staff(
        db,
        q=q,
        status=status_filter,
        page=page,
        page_size=page_size,
    )
