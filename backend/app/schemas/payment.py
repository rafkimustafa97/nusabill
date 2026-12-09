"""Pydantic v2 request and response schemas for Phase 7 fake gateway and callbacks."""

import uuid

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator

from app.core.payment_mode import FakePaymentMode
from app.models.enums import OrderStatus, PaymentAttemptStatus


class OrderPayRequest(BaseModel):
    """Optional JSON body for POST /orders/{id}/pay used in idempotency payload hashing."""

    model_config = ConfigDict(extra="forbid")

    note: str | None = Field(default=None, max_length=255)


class PaymentModeRequest(BaseModel):
    """Payload for POST /test/payment-mode."""

    model_config = ConfigDict(extra="forbid")

    mode: FakePaymentMode


class PaymentModeResponse(BaseModel):
    """Response returned by POST /test/payment-mode."""

    mode: FakePaymentMode


class PaymentCallbackRequest(BaseModel):
    """Payload sent to POST /payments/callback by the fake payment gateway."""

    model_config = ConfigDict(extra="forbid")

    provider_event_id: str = Field(..., min_length=1, max_length=128)
    attempt_id: uuid.UUID | None = Field(default=None)
    provider_ref: str | None = Field(default=None, max_length=128)
    event_type: str = Field(default="payment.callback", min_length=1, max_length=64)
    status: PaymentAttemptStatus
    amount: StrictInt | None = Field(default=None, ge=0)

    @field_validator("provider_event_id", "event_type")
    @classmethod
    def _strip_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank.")
        return cleaned


class PaymentCallbackResponse(BaseModel):
    """Result returned by POST /payments/callback after idempotent event processing."""

    event_id: uuid.UUID
    provider_event_id: str
    duplicate: bool
    processing_result: str
    attempt_id: uuid.UUID | None
    attempt_status: PaymentAttemptStatus | None
    order_id: uuid.UUID | None
    order_status: OrderStatus | None
