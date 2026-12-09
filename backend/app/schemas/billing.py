"""Pydantic v2 schemas for invoices and the refund lifecycle (Phase 8)."""

from datetime import datetime
import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.enums import RefundDestination, RefundStatus


def _clean_required_reason(value: str, field_label: str) -> str:
    """Strip whitespace and enforce non-empty reason text (1..1000 chars)."""
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"{field_label} must not be empty or whitespace only.")
    if len(cleaned) > 1000:
        raise ValueError(f"{field_label} must not exceed 1000 characters.")
    return cleaned


class InvoiceMetadataResponse(BaseModel):
    """Metadata representation of a generated sequential order invoice."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    order_id: uuid.UUID
    number: str
    issued_at: datetime


class RefundCreateRequest(BaseModel):
    """Payload for POST /orders/{order_id}/refund."""

    model_config = ConfigDict(extra="forbid")

    reason: str = Field(..., min_length=1, max_length=1000)

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        return _clean_required_reason(value, "reason")


class RefundApproveRequest(BaseModel):
    """Optional payload for POST /refunds/{refund_id}/approve."""

    model_config = ConfigDict(extra="forbid")

    reason: str | None = Field(default=None, max_length=1000)

    @field_validator("reason")
    @classmethod
    def validate_optional_reason(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        if len(cleaned) > 1000:
            raise ValueError("reason must not exceed 1000 characters.")
        return cleaned


class RefundRejectRequest(BaseModel):
    """Mandatory reason payload for POST /refunds/{refund_id}/reject."""

    model_config = ConfigDict(extra="forbid")

    reason: str = Field(..., min_length=1, max_length=1000)

    @field_validator("reason")
    @classmethod
    def validate_rejection_reason(cls, value: str) -> str:
        return _clean_required_reason(value, "reason")


class RefundResponse(BaseModel):
    """Detailed representation of a single order refund request and decision."""

    id: uuid.UUID
    order_id: uuid.UUID
    user_id: uuid.UUID
    requested_by: uuid.UUID
    amount: int
    reason: str
    decision_reason: str | None
    status: RefundStatus
    refund_destination: RefundDestination
    decided_by: uuid.UUID | None
    decided_at: datetime | None
    created_at: datetime
    updated_at: datetime


class RefundListResponse(BaseModel):
    """Paginated response envelope for GET /refunds."""

    items: list[RefundResponse]
    page: int
    page_size: int
    total: int
    total_pages: int
