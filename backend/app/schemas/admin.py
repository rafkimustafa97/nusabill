"""Pydantic v2 schemas for Admin user management, CS customer search, and audit logs."""

from datetime import datetime
from typing import Any
import uuid

from pydantic import BaseModel, ConfigDict, model_validator

from app.models.enums import UserRole, UserStatus


class AdminUserResponse(BaseModel):
    """Sanitized user representation for ADMIN user management (never exposes `password_hash`)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    full_name: str
    role: UserRole
    status: UserStatus
    failed_login_count: int
    locked_until: datetime | None
    created_at: datetime
    updated_at: datetime


class AdminUserListResponse(BaseModel):
    """Paginated response envelope for GET /admin/users."""

    items: list[AdminUserResponse]
    page: int
    page_size: int
    total: int
    total_pages: int


class AdminUserUpdateRequest(BaseModel):
    """Payload for PATCH /admin/users/{user_id} (`role` and/or `status`)."""

    model_config = ConfigDict(extra="forbid")

    role: UserRole | None = None
    status: UserStatus | None = None

    @model_validator(mode="after")
    def validate_at_least_one_field(self) -> "AdminUserUpdateRequest":
        if self.role is None and self.status is None:
            raise ValueError("At least one of 'role' or 'status' must be provided.")
        return self


class CustomerSummaryResponse(BaseModel):
    """Customer directory entry returned to CS and ADMIN via GET /customers."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    full_name: str
    role: UserRole
    status: UserStatus
    created_at: datetime


class CustomerSummaryListResponse(BaseModel):
    """Paginated response envelope for GET /customers."""

    items: list[CustomerSummaryResponse]
    page: int
    page_size: int
    total: int
    total_pages: int


class AuditLogResponse(BaseModel):
    """Immutable audit log record returned by GET /admin/audit-logs."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    actor_id: uuid.UUID | None
    action: str
    entity_type: str
    entity_id: str | None
    before_payload: dict[str, Any] | None
    after_payload: dict[str, Any] | None
    created_at: datetime


class AuditLogListResponse(BaseModel):
    """Paginated response envelope for GET /admin/audit-logs."""

    items: list[AuditLogResponse]
    page: int
    page_size: int
    total: int
    total_pages: int
