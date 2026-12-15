"""Pydantic v2 request and response schemas for Phase 10 testability hooks (`/test/*`)."""

from datetime import datetime, timezone
import uuid

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    field_validator,
    model_validator,
)

from app.core.bug_flags import BugFlag
from app.core.payment_mode import FakePaymentMode
from app.models.enums import DiscountType, OrderStatus, UserRole, UserStatus
from app.schemas.auth import normalize_email, validate_password_policy
from app.schemas.catalog import normalize_and_validate_sku
from app.schemas.promo import normalize_promo_code


def _ensure_utc(dt: datetime) -> datetime:
    """Normalize naive or aware datetime to UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


class TestClockRequest(BaseModel):
    """Payload for POST /test/clock (provide either `offset_seconds` OR `advance_seconds`)."""

    model_config = ConfigDict(extra="forbid")

    offset_seconds: StrictInt | None = Field(
        default=None,
        description="Set absolute clock offset in seconds relative to real UTC (0 resets clock)",
    )
    advance_seconds: StrictInt | None = Field(
        default=None,
        description="Shift current virtual clock offset relatively by N seconds (+/-)",
    )

    @model_validator(mode="after")
    def validate_exclusive_clock_operation(self) -> "TestClockRequest":
        if (self.offset_seconds is None) == (self.advance_seconds is None):
            raise ValueError(
                "Provide exactly one of 'offset_seconds' (set absolute) or 'advance_seconds' (shift relative)."
            )
        return self


class TestClockResponse(BaseModel):
    """Response returned by POST /test/clock."""

    offset_seconds: int
    current_utc: datetime


class BaselineUsersSummary(BaseModel):
    """Deterministic baseline user accounts created by POST /test/reset."""

    admin_id: uuid.UUID
    admin_email: str
    cs_id: uuid.UUID
    cs_email: str
    customer_id: uuid.UUID
    customer_email: str
    default_password: str


class TestResetResponse(BaseModel):
    """Summary returned by POST /test/reset after truncating DB and seeding baseline data."""

    message: str
    clock_offset_seconds: int
    payment_mode: FakePaymentMode
    users: BaselineUsersSummary
    seeded_products: int
    seeded_promos: int
    evaluated_at: datetime


class SeedUserSpec(BaseModel):
    """Specification for creating a custom user (and optional wallet balance) in POST /test/seed."""

    model_config = ConfigDict(extra="forbid")

    key: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        description="Optional local alias so orders in the same request can reference `customer_key`",
    )
    email: str | None = Field(default=None, min_length=3, max_length=255)
    password: str = Field(default="Password123", max_length=128)
    full_name: str = Field(default="Seeded User", min_length=1, max_length=150)
    role: UserRole = Field(default=UserRole.CUSTOMER)
    status: UserStatus = Field(default=UserStatus.ACTIVE)
    initial_balance: StrictInt = Field(default=0, ge=0)

    @field_validator("key")
    @classmethod
    def _clean_key(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("key must not be blank.")
        return cleaned

    @field_validator("email")
    @classmethod
    def _clean_email(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_email(value)

    @field_validator("password")
    @classmethod
    def _check_password(cls, value: str) -> str:
        return validate_password_policy(value)

    @field_validator("full_name")
    @classmethod
    def _clean_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("full_name must not be blank.")
        return cleaned

    @model_validator(mode="after")
    def _validate_balance_only_for_customer(self) -> "SeedUserSpec":
        if self.initial_balance > 0 and self.role != UserRole.CUSTOMER:
            raise ValueError("initial_balance > 0 is only valid for CUSTOMER role.")
        return self


class SeedPromoSpec(BaseModel):
    """Specification for creating a custom promotional code in POST /test/seed."""

    model_config = ConfigDict(extra="forbid")

    key: str | None = Field(default=None, min_length=1, max_length=64)
    code: str = Field(..., min_length=2, max_length=64)
    discount_type: DiscountType
    value: StrictInt = Field(..., gt=0)
    max_discount: StrictInt | None = Field(default=None, gt=0)
    min_spend: StrictInt = Field(default=0, ge=0)
    quota: StrictInt = Field(default=100, ge=0)
    used: StrictInt = Field(default=0, ge=0)
    valid_from: datetime | None = Field(default=None)
    valid_to: datetime | None = Field(default=None)
    active: bool = Field(default=True)

    @field_validator("key")
    @classmethod
    def _clean_key(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("key must not be blank.")
        return cleaned

    @field_validator("code")
    @classmethod
    def _clean_code(cls, value: str) -> str:
        return normalize_promo_code(value)

    @field_validator("valid_from", "valid_to")
    @classmethod
    def _normalize_dt(cls, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        return _ensure_utc(value)

    @model_validator(mode="after")
    def _validate_promo_rules(self) -> "SeedPromoSpec":
        if self.discount_type == DiscountType.PERCENT and self.value > 10_000:
            raise ValueError("PERCENT promo value is in basis points (1..10000).")
        if self.discount_type == DiscountType.FIXED and self.max_discount is not None:
            raise ValueError("max_discount must be null for FIXED promos.")
        if self.used > self.quota:
            raise ValueError("used cannot exceed quota.")
        if (
            self.valid_from is not None
            and self.valid_to is not None
            and self.valid_to <= self.valid_from
        ):
            raise ValueError("valid_to must be strictly later than valid_from.")
        return self


class SeedOrderItemSpec(BaseModel):
    """Line item inside `SeedOrderSpec` (specify either `product_id` or `sku`)."""

    model_config = ConfigDict(extra="forbid")

    product_id: uuid.UUID | None = Field(default=None)
    sku: str | None = Field(default=None, min_length=2, max_length=64)
    qty: StrictInt = Field(default=1, gt=0, le=10_000)

    @field_validator("sku")
    @classmethod
    def _clean_sku(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_and_validate_sku(value)

    @model_validator(mode="after")
    def _validate_product_ref(self) -> "SeedOrderItemSpec":
        if (self.product_id is None) == (self.sku is None):
            raise ValueError("Provide exactly one of 'product_id' or 'sku' per order item.")
        return self


class SeedOrderSpec(BaseModel):
    """Specification for creating an order in any lifecycle status with valid invariants."""

    model_config = ConfigDict(extra="forbid")

    customer_id: uuid.UUID | None = Field(default=None)
    customer_email: str | None = Field(default=None)
    customer_key: str | None = Field(default=None)
    items: list[SeedOrderItemSpec] = Field(..., min_length=1, max_length=100)
    status: OrderStatus = Field(default=OrderStatus.PENDING_PAYMENT)
    promo_id: uuid.UUID | None = Field(default=None)
    promo_code: str | None = Field(default=None)
    promo_key: str | None = Field(default=None)
    paid_age_seconds: StrictInt = Field(
        default=0,
        ge=0,
        description="Backdate `paid_at` by N seconds before current virtual clock for paid/refund states",
    )
    refund_reason: str = Field(default="Seeded refund request", min_length=1, max_length=1000)
    decision_reason: str | None = Field(default=None, max_length=1000)

    @field_validator("customer_email")
    @classmethod
    def _clean_customer_email(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_email(value)

    @field_validator("promo_code")
    @classmethod
    def _clean_promo_code(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip().upper()

    @model_validator(mode="after")
    def _validate_references(self) -> "SeedOrderSpec":
        cust_refs = [
            ref is not None
            for ref in (self.customer_id, self.customer_email, self.customer_key)
        ]
        if sum(cust_refs) != 1:
            raise ValueError(
                "Provide exactly one of 'customer_id', 'customer_email', or 'customer_key'."
            )
        promo_refs = [
            ref is not None
            for ref in (self.promo_id, self.promo_code, self.promo_key)
        ]
        if sum(promo_refs) > 1:
            raise ValueError(
                "Provide at most one of 'promo_id', 'promo_code', or 'promo_key'."
            )
        return self


class TestSeedRequest(BaseModel):
    """Payload for POST /test/seed supporting users, promos, and orders in one call."""

    model_config = ConfigDict(extra="forbid")

    users: list[SeedUserSpec] = Field(default_factory=list, max_length=50)
    promos: list[SeedPromoSpec] = Field(default_factory=list, max_length=50)
    orders: list[SeedOrderSpec] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def _require_non_empty_seed(self) -> "TestSeedRequest":
        if not self.users and not self.promos and not self.orders:
            raise ValueError("At least one of 'users', 'promos', or 'orders' must be non-empty.")
        return self


class SeededUserResult(BaseModel):
    """Created user identifiers returned by POST /test/seed."""

    key: str | None
    id: uuid.UUID
    email: str
    role: UserRole
    status: UserStatus
    wallet_id: uuid.UUID | None
    wallet_balance: int | None


class SeededPromoResult(BaseModel):
    """Created promo identifiers returned by POST /test/seed."""

    key: str | None
    id: uuid.UUID
    code: str


class SeededOrderResult(BaseModel):
    """Created order (and companion invoice/refund) identifiers returned by POST /test/seed."""

    id: uuid.UUID
    user_id: uuid.UUID
    status: OrderStatus
    subtotal: int
    discount: int
    total: int
    invoice_id: uuid.UUID | None
    invoice_number: str | None
    refund_id: uuid.UUID | None


class TestSeedResponse(BaseModel):
    """Identifiers of all entities created by POST /test/seed."""

    users: list[SeededUserResult]
    promos: list[SeededPromoResult]
    orders: list[SeededOrderResult]


class TestBugsRequest(BaseModel):
    """Payload for POST /test/bugs to toggle runtime bug injection overrides."""

    model_config = ConfigDict(extra="forbid")

    flags: dict[BugFlag, StrictBool] = Field(
        default_factory=dict,
        description="Partial map of core BUG_* flags to enable/disable at runtime",
    )
    reset: StrictBool = Field(
        default=False,
        description="If true, clears existing runtime overrides back to base env before applying `flags`",
    )

    @model_validator(mode="after")
    def _require_flags_or_reset(self) -> "TestBugsRequest":
        if not self.flags and not self.reset:
            raise ValueError("Provide a non-empty 'flags' object or set 'reset' to true.")
        return self


class TestBugsResponse(BaseModel):
    """Current effective, base-env, and runtime-override states of all 8 core bug flags."""

    flags: dict[str, bool]
    active_flags: list[str]
    env_defaults: dict[str, bool]
    runtime_overrides: dict[str, bool]
