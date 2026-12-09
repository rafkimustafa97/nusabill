"""Order creation, ownership RBAC (BR-07), wallet payment, cancellation, and expiry service."""

from collections import OrderedDict
from datetime import datetime, timedelta, timezone
import math
from typing import Any
import uuid

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core.clock import clock
from app.core.errors import AppError
from app.models.catalog import Product
from app.models.enums import (
    LedgerRefType,
    LedgerType,
    OrderStatus,
    PaymentAttemptStatus,
    PaymentMethodType,
    PaymentProvider,
    PaymentPurpose,
    UserRole,
    UserStatus,
)
from app.models.order import Order, OrderItem
from app.models.payment import PaymentAttempt
from app.models.user import User
from app.schemas.order import (
    ExpiryJobResponse,
    OrderCreateRequest,
    OrderItemResponse,
    OrderListResponse,
    OrderPayResponse,
    OrderResponse,
)
from app.services.order_state import (
    TransitionActor,
    actor_from_role,
    apply_order_transition,
)
from app.services.wallet_service import debit_wallet_in_tx, ensure_user_wallet

ORDER_EXPIRY_MINUTES = 15


def _as_utc(dt: datetime) -> datetime:
    """Normalize datetime to timezone-aware UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def serialize_order(order: Order) -> OrderResponse:
    """Convert an `Order` ORM instance with loaded items into `OrderResponse`."""
    sorted_items = sorted(order.items, key=lambda item: (item.created_at, str(item.id)))
    item_responses = [
        OrderItemResponse(
            id=item.id,
            product_id=item.product_id,
            qty=item.qty,
            unit_price=item.unit_price,
            line_total=item.qty * item.unit_price,
        )
        for item in sorted_items
    ]
    return OrderResponse(
        id=order.id,
        user_id=order.user_id,
        created_by=order.created_by,
        status=order.status,
        subtotal=order.subtotal,
        discount=order.discount,
        total=order.total,
        promo_id=order.promo_id,
        expires_at=order.expires_at,
        paid_at=order.paid_at,
        created_at=order.created_at,
        updated_at=order.updated_at,
        items=item_responses,
    )


def _canonical_create_signature(
    owner_id: uuid.UUID,
    as_draft: bool,
    aggregated_items: OrderedDict[uuid.UUID, int],
) -> dict[str, Any]:
    """Build deterministic signature of an order creation payload for idempotency."""
    return {
        "customer_id": str(owner_id),
        "as_draft": as_draft,
        "items": [
            {"product_id": str(pid), "qty": qty}
            for pid, qty in sorted(aggregated_items.items(), key=lambda kv: str(kv[0]))
        ],
    }


def _resolve_order_owner(
    db: Session,
    actor_user: User,
    requested_customer_id: uuid.UUID | None,
) -> uuid.UUID:
    """Resolve target order owner enforcing CUSTOMER vs CS/ADMIN rules."""
    if actor_user.role == UserRole.CUSTOMER:
        if requested_customer_id is not None:
            raise AppError(
                code="FORBIDDEN",
                message="CUSTOMER cannot specify customer_id when creating an order.",
                status_code=403,
            )
        return actor_user.id

    # CS and ADMIN must specify a valid active CUSTOMER
    if requested_customer_id is None:
        raise AppError(
            code="VALIDATION_ERROR",
            message="customer_id is required when CS or ADMIN creates an order.",
            status_code=422,
            details={"field": "customer_id"},
        )

    target_customer = db.get(User, requested_customer_id)
    if (
        target_customer is None
        or target_customer.role != UserRole.CUSTOMER
    ):
        raise AppError(
            code="NOT_FOUND",
            message="Target customer not found.",
            status_code=404,
        )

    if target_customer.status != UserStatus.ACTIVE:
        raise AppError(
            code="FORBIDDEN",
            message="Target customer account is suspended.",
            status_code=403,
        )

    return target_customer.id


def _assert_order_access(order: Order | None, current_user: User) -> Order:
    """Enforce BR-07: missing orders or another customer's orders return 404 NOT_FOUND."""
    if order is None:
        raise AppError(
            code="NOT_FOUND",
            message="Order not found.",
            status_code=404,
        )

    if current_user.role == UserRole.CUSTOMER and order.user_id != current_user.id:
        raise AppError(
            code="NOT_FOUND",
            message="Order not found.",
            status_code=404,
        )

    return order


def create_order(
    db: Session,
    actor_user: User,
    payload: OrderCreateRequest,
    *,
    idempotency_key: str | None = None,
) -> OrderResponse:
    """Create a new order calculating all prices strictly from active DB products."""
    owner_id = _resolve_order_owner(db, actor_user, payload.customer_id)

    cleaned_key: str | None = None
    if idempotency_key is not None and idempotency_key.strip():
        cleaned_key = idempotency_key.strip()
        if len(cleaned_key) > 128:
            raise AppError(
                code="VALIDATION_ERROR",
                message="Idempotency-Key must not exceed 128 characters.",
                status_code=422,
                details={"field": "Idempotency-Key"},
            )

    aggregated: OrderedDict[uuid.UUID, int] = OrderedDict()
    for item in payload.items:
        aggregated[item.product_id] = aggregated.get(item.product_id, 0) + item.qty

    if cleaned_key is not None:
        existing = db.scalar(
            select(Order)
            .options(selectinload(Order.items))
            .where(
                Order.user_id == owner_id,
                Order.idempotency_key == cleaned_key,
            )
        )
        if existing is not None:
            existing_sig = {
                "customer_id": str(existing.user_id),
                "as_draft": existing.status == OrderStatus.DRAFT and existing.expires_at is None,
                "items": [
                    {"product_id": str(it.product_id), "qty": it.qty}
                    for it in sorted(existing.items, key=lambda x: str(x.product_id))
                ],
            }
            incoming_sig = _canonical_create_signature(owner_id, payload.as_draft, aggregated)
            if existing_sig != incoming_sig:
                raise AppError(
                    code="IDEMPOTENCY_CONFLICT",
                    message="Idempotency-Key was already used with a different order payload.",
                    status_code=409,
                    details={"idempotency_key": cleaned_key},
                )
            return serialize_order(existing)

    product_ids = list(aggregated.keys())
    products = {
        p.id: p
        for p in db.scalars(
            select(Product).where(
                Product.id.in_(product_ids),
                Product.active.is_(True),
            )
        ).all()
    }

    missing_ids = [str(pid) for pid in product_ids if pid not in products]
    if missing_ids:
        raise AppError(
            code="NOT_FOUND",
            message="One or more products were not found or are inactive.",
            status_code=404,
            details={"missing_product_ids": missing_ids},
        )

    now = clock.now()
    subtotal = sum(products[pid].price * qty for pid, qty in aggregated.items())
    initial_status = OrderStatus.DRAFT if payload.as_draft else OrderStatus.PENDING_PAYMENT
    expires_at = (
        None
        if payload.as_draft
        else now + timedelta(minutes=ORDER_EXPIRY_MINUTES)
    )

    order = Order(
        user_id=owner_id,
        created_by=actor_user.id,
        status=initial_status,
        subtotal=subtotal,
        discount=0,
        total=subtotal,
        promo_id=None,
        expires_at=expires_at,
        paid_at=None,
        idempotency_key=cleaned_key,
        created_at=now,
        updated_at=now,
    )
    db.add(order)
    db.flush()

    for pid, qty in aggregated.items():
        db.add(
            OrderItem(
                order_id=order.id,
                product_id=pid,
                qty=qty,
                unit_price=products[pid].price,
                created_at=now,
                updated_at=now,
            )
        )

    db.commit()
    loaded = db.scalar(
        select(Order).options(selectinload(Order.items)).where(Order.id == order.id)
    )
    assert loaded is not None
    return serialize_order(loaded)


def get_order_detail(
    db: Session,
    current_user: User,
    order_id: uuid.UUID,
) -> OrderResponse:
    """Return single order details enforcing BR-07 customer isolation."""
    order = db.scalar(
        select(Order).options(selectinload(Order.items)).where(Order.id == order_id)
    )
    checked = _assert_order_access(order, current_user)
    return serialize_order(checked)


def list_orders(
    db: Session,
    current_user: User,
    *,
    status: OrderStatus | None = None,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    customer_id: uuid.UUID | None = None,
    page: int = 1,
    page_size: int = 20,
) -> OrderListResponse:
    """List paginated orders (own orders for CUSTOMER, all orders for CS/ADMIN)."""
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
    if current_user.role == UserRole.CUSTOMER:
        if customer_id is not None and customer_id != current_user.id:
            raise AppError(
                code="FORBIDDEN",
                message="CUSTOMER cannot filter orders belonging to other users.",
                status_code=403,
            )
        filters.append(Order.user_id == current_user.id)
    elif customer_id is not None:
        filters.append(Order.user_id == customer_id)

    if status is not None:
        filters.append(Order.status == status)

    if from_utc is not None:
        filters.append(Order.created_at >= from_utc)

    if to_utc is not None:
        filters.append(Order.created_at <= to_utc)

    total = int(db.scalar(select(func.count(Order.id)).where(*filters)) or 0)
    total_pages = math.ceil(total / page_size) if total > 0 else 0

    rows = list(
        db.scalars(
            select(Order)
            .options(selectinload(Order.items))
            .where(*filters)
            .order_by(Order.created_at.desc(), Order.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
    )

    return OrderListResponse(
        items=[serialize_order(row) for row in rows],
        page=page,
        page_size=page_size,
        total=total,
        total_pages=total_pages,
    )


def submit_draft_order(
    db: Session,
    current_user: User,
    order_id: uuid.UUID,
) -> OrderResponse:
    """Transition an order from DRAFT -> PENDING_PAYMENT and start its 15-minute expiry window."""
    order = db.scalar(
        select(Order)
        .options(selectinload(Order.items))
        .where(Order.id == order_id)
        .with_for_update()
    )
    order = _assert_order_access(order, current_user)

    now = clock.now()
    apply_order_transition(
        order,
        OrderStatus.PENDING_PAYMENT,
        actor_from_role(current_user.role),
    )
    order.expires_at = now + timedelta(minutes=ORDER_EXPIRY_MINUTES)
    order.updated_at = now
    db.commit()
    db.refresh(order)
    return serialize_order(order)


def pay_order_with_wallet(
    db: Session,
    current_user: User,
    order_id: uuid.UUID,
    *,
    idempotency_key: str | None = None,
) -> OrderPayResponse:
    """Pay a PENDING_PAYMENT order using the order owner's wallet balance.

    Lock order strictly follows `1. Order FOR UPDATE -> 2. Wallet FOR UPDATE`
    to prevent deadlocks and duplicate charges.
    """
    order = db.scalar(
        select(Order)
        .options(selectinload(Order.items))
        .where(Order.id == order_id)
        .with_for_update()
    )
    order = _assert_order_access(order, current_user)

    resolved_key = (
        idempotency_key.strip()
        if idempotency_key is not None and idempotency_key.strip()
        else f"order-pay-{uuid.uuid4()}"
    )
    if len(resolved_key) > 128:
        raise AppError(
            code="VALIDATION_ERROR",
            message="Idempotency-Key must not exceed 128 characters.",
            status_code=422,
            details={"field": "Idempotency-Key"},
        )

    # BR-02: Check idempotency key for this user BEFORE state transition errors
    existing_attempt = db.scalar(
        select(PaymentAttempt).where(
            PaymentAttempt.user_id == order.user_id,
            PaymentAttempt.idempotency_key == resolved_key,
        )
    )
    if existing_attempt is not None:
        if (
            existing_attempt.purpose != PaymentPurpose.ORDER
            or existing_attempt.order_id != order.id
        ):
            raise AppError(
                code="IDEMPOTENCY_CONFLICT",
                message="Idempotency-Key was already used for a different payment request.",
                status_code=409,
                details={"idempotency_key": resolved_key},
            )
        wallet = ensure_user_wallet(db, order.user_id)
        return OrderPayResponse(
            order=serialize_order(order),
            attempt_id=existing_attempt.id,
            attempt_status=existing_attempt.status,
            amount=existing_attempt.amount,
            fee=existing_attempt.fee,
            wallet_balance=wallet.balance,
        )

    now = clock.now()

    # Real-time BR-04 guard: expire overdue PENDING_PAYMENT order before allowing payment
    if (
        order.status == OrderStatus.PENDING_PAYMENT
        and order.expires_at is not None
        and _as_utc(order.expires_at) <= now
    ):
        apply_order_transition(order, OrderStatus.EXPIRED, TransitionActor.SYSTEM)
        order.updated_at = now
        db.commit()
        raise AppError(
            code="INVALID_STATE_TRANSITION",
            message="Order has expired and can no longer be paid.",
            status_code=409,
            details={
                "from_status": OrderStatus.EXPIRED.value,
                "to_status": OrderStatus.PAID.value,
            },
        )

    actor = actor_from_role(current_user.role)
    # Validate state transition BEFORE touching promo quota or wallet balance
    from app.services.order_state import validate_order_transition
    from app.services.promo_service import consume_promo_on_payment_in_tx

    validate_order_transition(order.status, OrderStatus.PAID, actor)

    # Lock order: 1. Order -> 2. Promo (if applied) -> 3. Wallet (ADR-010)
    consume_promo_on_payment_in_tx(db, order=order, now=now)

    if order.total == 0:
        # 100% discount (`orders.total == 0`): settle order cleanly without Rp0 ledger/attempt rows
        wallet = ensure_user_wallet(db, order.user_id)
        apply_order_transition(order, OrderStatus.PAID, actor)
        order.paid_at = now
        order.updated_at = now
        db.commit()
        db.refresh(order)
        return OrderPayResponse(
            order=serialize_order(order),
            attempt_id=None,
            attempt_status=PaymentAttemptStatus.PAID,
            amount=0,
            fee=0,
            wallet_balance=wallet.balance,
        )

    # Debit wallet (acquires SELECT ... FOR UPDATE on Wallet; raises 409 INSUFFICIENT_BALANCE if short)
    wallet, _ = debit_wallet_in_tx(
        db,
        user_id=order.user_id,
        amount=order.total,
        ledger_type=LedgerType.PURCHASE,
        ref_type=LedgerRefType.ORDER,
        ref_id=order.id,
        description=f"Wallet payment for order {order.id}",
        now=now,
    )

    attempt = PaymentAttempt(
        purpose=PaymentPurpose.ORDER,
        order_id=order.id,
        user_id=order.user_id,
        method_type=PaymentMethodType.WALLET,
        channel="WALLET",
        provider=PaymentProvider.FAKE,
        provider_ref=f"WALLET-{uuid.uuid4().hex[:12].upper()}",
        amount=order.total,
        fee=0,
        paid_amount=order.total,
        status=PaymentAttemptStatus.PAID,
        expires_at=None,
        paid_at=now,
        idempotency_key=resolved_key,
        request_payload={"order_id": str(order.id), "method": "WALLET"},
        response_payload={"paid_amount": order.total},
        created_at=now,
        updated_at=now,
    )
    db.add(attempt)
    db.flush()

    apply_order_transition(order, OrderStatus.PAID, actor)
    order.paid_at = now
    order.updated_at = now

    db.commit()
    db.refresh(order)
    return OrderPayResponse(
        order=serialize_order(order),
        attempt_id=attempt.id,
        attempt_status=attempt.status,
        amount=attempt.amount,
        fee=attempt.fee,
        wallet_balance=wallet.balance,
    )


def cancel_order(
    db: Session,
    current_user: User,
    order_id: uuid.UUID,
) -> OrderResponse:
    """Cancel a DRAFT or PENDING_PAYMENT order via central transition table."""
    order = db.scalar(
        select(Order)
        .options(selectinload(Order.items))
        .where(Order.id == order_id)
        .with_for_update()
    )
    order = _assert_order_access(order, current_user)

    now = clock.now()
    # If already overdue while PENDING_PAYMENT, transition to EXPIRED first -> cancel fails 409
    if (
        order.status == OrderStatus.PENDING_PAYMENT
        and order.expires_at is not None
        and _as_utc(order.expires_at) <= now
    ):
        apply_order_transition(order, OrderStatus.EXPIRED, TransitionActor.SYSTEM)
        order.updated_at = now
        db.commit()

    apply_order_transition(
        order,
        OrderStatus.CANCELLED,
        actor_from_role(current_user.role),
    )
    order.updated_at = now
    db.commit()
    db.refresh(order)
    return serialize_order(order)


def advance_order_fulfillment(
    db: Session,
    staff_user: User,
    order_id: uuid.UUID,
    target_status: OrderStatus,
) -> OrderResponse:
    """Advance paid order fulfillment (`PAID -> PROCESSING -> COMPLETED`) for CS/ADMIN."""
    if target_status not in (OrderStatus.PROCESSING, OrderStatus.COMPLETED):
        raise AppError(
            code="INVALID_STATE_TRANSITION",
            message=(
                f"Fulfillment endpoint only supports PROCESSING or COMPLETED, "
                f"got {target_status.value}."
            ),
            status_code=409,
            details={"to_status": target_status.value},
        )

    order = db.scalar(
        select(Order)
        .options(selectinload(Order.items))
        .where(Order.id == order_id)
        .with_for_update()
    )
    if order is None:
        raise AppError(
            code="NOT_FOUND",
            message="Order not found.",
            status_code=404,
        )

    now = clock.now()
    apply_order_transition(
        order,
        target_status,
        actor_from_role(staff_user.role),
    )
    order.updated_at = now
    db.commit()
    db.refresh(order)
    return serialize_order(order)


def run_order_expiry_job(db: Session) -> ExpiryJobResponse:
    """Transition all overdue PENDING_PAYMENT orders (`expires_at <= clock.now()`) to EXPIRED."""
    now = clock.now()
    overdue_orders = list(
        db.scalars(
            select(Order)
            .where(
                Order.status == OrderStatus.PENDING_PAYMENT,
                Order.expires_at.is_not(None),
                Order.expires_at <= now,
            )
            .order_by(Order.created_at.asc(), Order.id.asc())
            .with_for_update()
        ).all()
    )

    expired_ids: list[uuid.UUID] = []
    for order in overdue_orders:
        apply_order_transition(order, OrderStatus.EXPIRED, TransitionActor.SYSTEM)
        order.updated_at = now
        expired_ids.append(order.id)

    db.commit()
    return ExpiryJobResponse(
        expired_count=len(expired_ids),
        expired_order_ids=expired_ids,
        evaluated_at=now,
    )
