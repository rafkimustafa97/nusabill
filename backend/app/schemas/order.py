"""Pydantic v2 request and response schemas for orders and state transitions."""

from datetime import datetime
import uuid

from pydantic import BaseModel, ConfigDict, Field, StrictInt

from app.models.enums import OrderStatus, PaymentAttemptStatus


class OrderItemInput(BaseModel):
    """Single item in POST /orders.

    Optional `unit_price`/`price` fields are accepted without schema error so QA tests
    can attempt client-side price tampering, which the server strictly ignores.
    """

    model_config = ConfigDict(extra="forbid")

    product_id: uuid.UUID
    qty: StrictInt = Field(..., gt=0, le=10_000)
    unit_price: int | None = Field(default=None, description="Ignored; computed server-side")
    price: int | None = Field(default=None, description="Ignored; computed server-side")


class OrderCreateRequest(BaseModel):
    """Payload for POST /orders."""

    model_config = ConfigDict(extra="forbid")

    items: list[OrderItemInput] = Field(..., min_length=1, max_length=100)
    customer_id: uuid.UUID | None = Field(
        default=None,
        description="Target CUSTOMER ID (required for CS/ADMIN, forbidden for CUSTOMER)",
    )
    as_draft: bool = Field(
        default=False,
        description="When true, creates order in DRAFT without expiry timer",
    )


class OrderFulfillmentStatusRequest(BaseModel):
    """Payload for POST /orders/{id}/status (CS/ADMIN fulfillment progression)."""

    model_config = ConfigDict(extra="forbid")

    status: OrderStatus


class OrderItemResponse(BaseModel):
    """Line item snapshot inside an OrderResponse."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    product_id: uuid.UUID
    qty: int
    unit_price: int
    line_total: int


class OrderResponse(BaseModel):
    """Detailed representation of an order and its line items."""

    id: uuid.UUID
    user_id: uuid.UUID
    created_by: uuid.UUID
    status: OrderStatus
    subtotal: int
    discount: int
    total: int
    promo_id: uuid.UUID | None
    expires_at: datetime | None
    paid_at: datetime | None
    created_at: datetime
    updated_at: datetime
    items: list[OrderItemResponse]


class OrderListResponse(BaseModel):
    """Paginated response envelope for GET /orders."""

    items: list[OrderResponse]
    page: int
    page_size: int
    total: int
    total_pages: int


class OrderPayResponse(BaseModel):
    """Response returned by POST /orders/{id}/pay."""

    order: OrderResponse
    attempt_id: uuid.UUID | None
    attempt_status: PaymentAttemptStatus
    amount: int
    fee: int
    wallet_balance: int


class ExpiryJobResponse(BaseModel):
    """Summary returned by POST /test/run-expiry."""

    expired_count: int
    expired_order_ids: list[uuid.UUID]
    evaluated_at: datetime
