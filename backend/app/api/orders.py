"""Order lifecycle, wallet payment, cancellation, and staff fulfillment API endpoints."""

from datetime import datetime
import uuid

from fastapi import APIRouter, Body, Depends, Header, Query, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.deps import get_current_user, require_role
from app.models.enums import OrderStatus, UserRole
from app.models.user import User
from app.schemas.order import (
    OrderCreateRequest,
    OrderFulfillmentStatusRequest,
    OrderListResponse,
    OrderPayResponse,
    OrderResponse,
)
from app.schemas.payment import OrderPayRequest
from app.schemas.promo import ApplyPromoRequest
from app.services.order_service import (
    advance_order_fulfillment,
    cancel_order,
    create_order,
    get_order_detail,
    list_orders,
    pay_order_with_wallet,
    submit_draft_order,
)
from app.services.promo_service import apply_promo_to_order, remove_promo_from_order

router = APIRouter(tags=["orders"])


@router.post(
    "/orders",
    response_model=OrderResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_new_order(
    payload: OrderCreateRequest,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrderResponse:
    """Create a new order (CUSTOMER for self; CS/ADMIN on behalf of `customer_id`)."""
    return create_order(
        db,
        current_user,
        payload,
        idempotency_key=idempotency_key,
    )


@router.get("/orders", response_model=OrderListResponse)
def get_orders_list(
    status_filter: OrderStatus | None = Query(default=None, alias="status"),
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
    customer_id: uuid.UUID | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrderListResponse:
    """List orders with pagination and status/date filters (BR-07 isolation for CUSTOMER)."""
    return list_orders(
        db,
        current_user,
        status=status_filter,
        date_from=date_from,
        date_to=date_to,
        customer_id=customer_id,
        page=page,
        page_size=page_size,
    )


@router.get("/orders/{order_id}", response_model=OrderResponse)
def get_single_order(
    order_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrderResponse:
    """Retrieve order detail by UUID (returns 404 for another customer's order per BR-07)."""
    return get_order_detail(db, current_user, order_id)


@router.post("/orders/{order_id}/submit", response_model=OrderResponse)
def submit_order(
    order_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrderResponse:
    """Transition a DRAFT order to PENDING_PAYMENT and start its 15-minute timer."""
    return submit_draft_order(db, current_user, order_id)


@router.post("/orders/{order_id}/apply-promo", response_model=OrderResponse)
def apply_order_promo(
    order_id: uuid.UUID,
    payload: ApplyPromoRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrderResponse:
    """Apply or replace a promotional code on an unpaid (`DRAFT` / `PENDING_PAYMENT`) order."""
    return apply_promo_to_order(db, current_user, order_id, payload.code)


@router.delete("/orders/{order_id}/promo", response_model=OrderResponse)
def detach_order_promo(
    order_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrderResponse:
    """Remove an applied promo from an unpaid order and restore full total."""
    return remove_promo_from_order(db, current_user, order_id)


@router.post("/orders/{order_id}/pay", response_model=OrderPayResponse)
def pay_order(
    order_id: uuid.UUID,
    payload: OrderPayRequest | None = Body(default=None),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrderPayResponse:
    """Pay a PENDING_PAYMENT order (requires Idempotency-Key header)."""
    return pay_order_with_wallet(
        db,
        current_user,
        order_id,
        idempotency_key=idempotency_key,
        pay_request=payload,
    )


@router.post("/orders/{order_id}/cancel", response_model=OrderResponse)
def cancel_existing_order(
    order_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrderResponse:
    """Cancel an unpaid order (`DRAFT` or `PENDING_PAYMENT` -> `CANCELLED`)."""
    return cancel_order(db, current_user, order_id)


@router.post("/orders/{order_id}/status", response_model=OrderResponse)
def update_fulfillment_status(
    order_id: uuid.UUID,
    payload: OrderFulfillmentStatusRequest,
    staff_user: User = Depends(require_role(UserRole.CS, UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> OrderResponse:
    """Advance paid order fulfillment (`PAID -> PROCESSING -> COMPLETED`, CS/ADMIN only)."""
    return advance_order_fulfillment(db, staff_user, order_id, payload.status)
