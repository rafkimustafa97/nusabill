"""Pydantic v2 request and response schemas for promotional codes and discounts."""

from datetime import datetime, timezone
import re
import uuid

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator, model_validator

from app.models.enums import DiscountType


PROMO_CODE_PATTERN = re.compile(r"^[A-Z0-9_-]{2,64}$")


def normalize_promo_code(raw_code: str) -> str:
    """Trim, uppercase, and validate promo code format."""
    cleaned = raw_code.strip().upper()
    if not PROMO_CODE_PATTERN.fullmatch(cleaned):
        raise ValueError(
            "Promo code must be 2..64 characters using only uppercase letters, digits, hyphens, or underscores."
        )
    return cleaned


def _ensure_utc(dt: datetime) -> datetime:
    """Normalize naive or aware datetime to UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


class ApplyPromoRequest(BaseModel):
    """Payload for POST /orders/{id}/apply-promo."""

    model_config = ConfigDict(extra="forbid")

    code: str = Field(..., min_length=1, max_length=64)

    @field_validator("code")
    @classmethod
    def _clean_lookup_code(cls, value: str) -> str:
        cleaned = value.strip().upper()
        if not cleaned:
            raise ValueError("Promo code cannot be blank.")
        return cleaned


class _PromoWriteBase(BaseModel):
    """Shared fields and cross-field validation for creating and updating promos."""

    model_config = ConfigDict(extra="forbid")

    code: str = Field(..., min_length=2, max_length=64)
    discount_type: DiscountType
    value: StrictInt = Field(
        ...,
        gt=0,
        description="PERCENT: integer basis points (1..10000); FIXED: integer Rupiah (> 0)",
    )
    max_discount: StrictInt | None = Field(
        default=None,
        gt=0,
        description="Optional cap in integer Rupiah (valid only for PERCENT promos)",
    )
    min_spend: StrictInt = Field(default=0, ge=0)
    quota: StrictInt = Field(..., ge=0)
    valid_from: datetime
    valid_to: datetime
    active: bool = Field(default=True)

    @field_validator("code")
    @classmethod
    def _validate_code(cls, value: str) -> str:
        return normalize_promo_code(value)

    @field_validator("valid_from", "valid_to")
    @classmethod
    def _normalize_timestamps(cls, value: datetime) -> datetime:
        return _ensure_utc(value)

    @model_validator(mode="after")
    def _validate_promo_domain_rules(self) -> "_PromoWriteBase":
        if self.valid_to <= self.valid_from:
            raise ValueError("valid_to must be strictly later than valid_from.")

        if self.discount_type == DiscountType.PERCENT and self.value > 10_000:
            raise ValueError(
                "PERCENT promo value is measured in basis points and cannot exceed 10000 (100%)."
            )

        if self.discount_type == DiscountType.FIXED and self.max_discount is not None:
            raise ValueError("max_discount is not applicable to FIXED discount promos.")

        return self


class PromoCreateRequest(_PromoWriteBase):
    """Payload for POST /admin/promos."""


class PromoUpdateRequest(_PromoWriteBase):
    """Payload for PUT /admin/promos/{id}."""


class PromoResponse(BaseModel):
    """Serialized promo representation for Admin promo endpoints."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    discount_type: DiscountType
    value: int
    max_discount: int | None
    min_spend: int
    quota: int
    used: int
    valid_from: datetime
    valid_to: datetime
    active: bool
    created_at: datetime
    updated_at: datetime


class PromoListResponse(BaseModel):
    """Paginated response envelope for GET /admin/promos."""

    items: list[PromoResponse]
    page: int
    page_size: int
    total: int
    total_pages: int
