"""Promo discount calculation, sequential validation (BR-03), atomic quota, and Admin CRUD."""

from datetime import datetime, timezone
import math
from typing import Any
import uuid

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.core.bug_flags import BugFlag, is_bug_enabled
from app.core.clock import clock
from app.core.errors import AppError
from app.models.billing import AuditLog
from app.models.catalog import Promo
from app.models.enums import DiscountType, OrderStatus
from app.models.order import Order
from app.models.user import User
from app.schemas.order import OrderResponse
from app.schemas.promo import (
    PromoCreateRequest,
    PromoListResponse,
    PromoResponse,
    PromoUpdateRequest,
)
from app.services.order_state import TransitionActor, apply_order_transition


def _as_utc(dt: datetime) -> datetime:
    """Normalize naive or aware datetime to UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _escape_like(term: str) -> str:
    """Escape SQL LIKE/ILIKE metacharacters (`\\`, `%`, `_`)."""
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _promo_audit_snapshot(promo: Promo) -> dict[str, Any]:
    """Serialize promo state for immutable audit_logs snapshots."""
    return {
        "code": promo.code,
        "discount_type": promo.discount_type.value,
        "value": promo.value,
        "max_discount": promo.max_discount,
        "min_spend": promo.min_spend,
        "quota": promo.quota,
        "used": promo.used,
        "valid_from": _as_utc(promo.valid_from).isoformat(),
        "valid_to": _as_utc(promo.valid_to).isoformat(),
        "active": promo.active,
    }


def calculate_promo_discount(
    *,
    subtotal: int,
    discount_type: DiscountType,
    value: int,
    max_discount: int | None = None,
) -> int:
    """Calculate integer Rupiah discount using strict floor division (ADR-002).

    - PERCENT: `value` is in integer basis points (1..10000, where 1000 = 10.00%).
      `raw = (subtotal * value) // 10000` (always floor), capped by `max_discount`
      iff `max_discount is not None`, and never exceeding `subtotal`.
    - FIXED: `value` is in integer Rupiah (> 0), capped at `subtotal`.
    """
    if subtotal <= 0:
        return 0

    if discount_type == DiscountType.PERCENT:
        # BUG_INJECTION: BUG_WRONG_ROUNDING — round percentage discount UP (ceil) instead of DOWN (floor) (violates SPEC Section 5 & ADR-002)
        if is_bug_enabled(BugFlag.BUG_WRONG_ROUNDING):
            raw_discount = (subtotal * value + 9_999) // 10_000
        else:
            raw_discount = (subtotal * value) // 10_000
        capped = (
            min(raw_discount, max_discount)
            if max_discount is not None
            else raw_discount
        )
        return min(capped, subtotal)

    return min(value, subtotal)


def validate_promo_for_order(
    promo: Promo | None,
    *,
    subtotal: int,
    now: datetime,
) -> Promo:
    """Validate promo eligibility in strict priority order mandated by BR-03 & ADR-010.

    Priority order:
    1. Missing or `active == False` -> 404 NOT_FOUND
    2. Outside inclusive `[valid_from, valid_to]` window -> 422 PROMO_EXPIRED
    3. `used >= quota` -> 422 PROMO_QUOTA_EXHAUSTED
    4. `subtotal < min_spend` -> 422 PROMO_MIN_SPEND
    """
    if promo is None or not promo.active:
        raise AppError(
            code="NOT_FOUND",
            message="Promo code not found.",
            status_code=404,
        )

    now_utc = _as_utc(now)
    valid_from_utc = _as_utc(promo.valid_from)
    valid_to_utc = _as_utc(promo.valid_to)
    # BUG_INJECTION: BUG_PROMO_EXPIRED_OK — accept expired promos outside valid date window (violates BR-03)
    if (now_utc < valid_from_utc or now_utc > valid_to_utc) and not is_bug_enabled(
        BugFlag.BUG_PROMO_EXPIRED_OK
    ):
        raise AppError(
            code="PROMO_EXPIRED",
            message="Promo code is outside its valid date window.",
            status_code=422,
            details={
                "code": promo.code,
                "valid_from": valid_from_utc.isoformat(),
                "valid_to": valid_to_utc.isoformat(),
            },
        )

    if promo.used >= promo.quota:
        raise AppError(
            code="PROMO_QUOTA_EXHAUSTED",
            message="Promo code quota has been exhausted.",
            status_code=422,
            details={
                "code": promo.code,
                "quota": promo.quota,
                "used": promo.used,
            },
        )

    if subtotal < promo.min_spend:
        raise AppError(
            code="PROMO_MIN_SPEND",
            message="Order subtotal does not meet the promo minimum spend.",
            status_code=422,
            details={
                "code": promo.code,
                "subtotal": subtotal,
                "min_spend": promo.min_spend,
            },
        )

    return promo


def _lock_editable_unpaid_order(
    db: Session,
    current_user: User,
    order_id: uuid.UUID,
    now: datetime,
) -> Order:
    """Load & lock an order, enforce BR-07 ownership, and verify pre-PAID editable state."""
    from app.services.order_service import _assert_order_access

    order = db.scalar(
        select(Order)
        .options(selectinload(Order.items))
        .where(Order.id == order_id)
        .with_for_update()
    )
    order = _assert_order_access(order, current_user)

    # Real-time expiry check for overdue PENDING_PAYMENT orders
    if (
        order.status == OrderStatus.PENDING_PAYMENT
        and order.expires_at is not None
        and _as_utc(order.expires_at) <= now
    ):
        apply_order_transition(order, OrderStatus.EXPIRED, TransitionActor.SYSTEM)
        order.updated_at = now
        db.commit()

    if order.status not in (OrderStatus.DRAFT, OrderStatus.PENDING_PAYMENT):
        raise AppError(
            code="INVALID_STATE_TRANSITION",
            message=f"Cannot modify promo when order is in {order.status.value} state.",
            status_code=409,
            details={"order_status": order.status.value},
        )

    return order


def apply_promo_to_order(
    db: Session,
    current_user: User,
    order_id: uuid.UUID,
    raw_code: str,
) -> OrderResponse:
    """Apply or replace a promo on an unpaid order without consuming `promos.used`."""
    from app.services.order_service import serialize_order

    now = clock.now()
    order = _lock_editable_unpaid_order(db, current_user, order_id, now)

    normalized_code = raw_code.strip().upper()
    promo = db.scalar(
        select(Promo).where(func.lower(Promo.code) == normalized_code.lower())
    )
    valid_promo = validate_promo_for_order(
        promo,
        subtotal=order.subtotal,
        now=now,
    )

    discount = calculate_promo_discount(
        subtotal=order.subtotal,
        discount_type=valid_promo.discount_type,
        value=valid_promo.value,
        max_discount=valid_promo.max_discount,
    )

    # Replacing a previous promo requires no quota rollback because quota is only consumed at PAID
    order.promo_id = valid_promo.id
    order.discount = discount
    order.total = order.subtotal - discount
    order.updated_at = now

    db.commit()
    db.refresh(order)
    return serialize_order(order)


def remove_promo_from_order(
    db: Session,
    current_user: User,
    order_id: uuid.UUID,
) -> OrderResponse:
    """Detach any applied promo from an unpaid order and restore `total = subtotal`."""
    from app.services.order_service import serialize_order

    now = clock.now()
    order = _lock_editable_unpaid_order(db, current_user, order_id, now)

    order.promo_id = None
    order.discount = 0
    order.total = order.subtotal
    order.updated_at = now

    db.commit()
    db.refresh(order)
    return serialize_order(order)


def consume_promo_on_payment_in_tx(
    db: Session,
    *,
    order: Order,
    now: datetime,
) -> Promo | None:
    """Lock `Promo` (`SELECT ... FOR UPDATE`), re-validate eligibility, and increment `used`.

    Must be called after locking `Order` and BEFORE debiting `Wallet` (`Order -> Promo -> Wallet`)
    so an exhausted/expired promo aborts cleanly without touching wallet balance.
    """
    if order.promo_id is None:
        return None

    promo = db.scalar(
        select(Promo)
        .where(Promo.id == order.promo_id)
        .with_for_update()
    )
    valid_promo = validate_promo_for_order(
        promo,
        subtotal=order.subtotal,
        now=now,
    )

    expected_discount = calculate_promo_discount(
        subtotal=order.subtotal,
        discount_type=valid_promo.discount_type,
        value=valid_promo.value,
        max_discount=valid_promo.max_discount,
    )
    order.discount = expected_discount
    order.total = order.subtotal - expected_discount

    valid_promo.used += 1
    valid_promo.updated_at = now
    db.flush()
    return valid_promo


def release_promo_on_refund_in_tx(
    db: Session,
    *,
    promo_id: uuid.UUID | None,
    now: datetime | None = None,
) -> None:
    """Atomically return 1 unit of promo quota when a paid order's refund is approved."""
    if promo_id is None:
        return

    promo = db.scalar(
        select(Promo)
        .where(Promo.id == promo_id)
        .with_for_update()
    )
    if promo is not None and promo.used > 0:
        promo.used -= 1
        promo.updated_at = now or clock.now()
        db.flush()


def list_admin_promos(
    db: Session,
    *,
    q: str | None = None,
    active: bool | None = None,
    page: int = 1,
    page_size: int = 20,
) -> PromoListResponse:
    """Return paginated promo list for ADMIN."""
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

    filters = []
    if active is not None:
        filters.append(Promo.active.is_(active))

    if q is not None and q.strip():
        pattern = f"%{_escape_like(q.strip())}%"
        filters.append(Promo.code.ilike(pattern, escape="\\"))

    total = int(db.scalar(select(func.count(Promo.id)).where(*filters)) or 0)
    total_pages = math.ceil(total / page_size) if total > 0 else 0

    rows = list(
        db.scalars(
            select(Promo)
            .where(*filters)
            .order_by(Promo.code.asc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
    )

    return PromoListResponse(
        items=[PromoResponse.model_validate(row) for row in rows],
        page=page,
        page_size=page_size,
        total=total,
        total_pages=total_pages,
    )


def get_admin_promo_by_id(db: Session, promo_id: uuid.UUID) -> Promo:
    """Fetch a single promo by UUID for ADMIN."""
    promo = db.get(Promo, promo_id)
    if promo is None:
        raise AppError(
            code="NOT_FOUND",
            message="Promo not found.",
            status_code=404,
        )
    return promo


def create_promo(
    db: Session,
    admin_user: User,
    payload: PromoCreateRequest,
) -> Promo:
    """Create a new promo and record PROMO_CREATE in audit_logs (BR-10)."""
    existing = db.scalar(
        select(Promo.id).where(func.lower(Promo.code) == payload.code.lower())
    )
    if existing is not None:
        raise AppError(
            code="CONFLICT",
            message="Promo code already exists.",
            status_code=409,
            details={"code": payload.code},
        )

    now = clock.now()
    promo = Promo(
        code=payload.code,
        discount_type=payload.discount_type,
        value=payload.value,
        max_discount=payload.max_discount,
        min_spend=payload.min_spend,
        quota=payload.quota,
        used=0,
        valid_from=payload.valid_from,
        valid_to=payload.valid_to,
        active=payload.active,
        created_at=now,
        updated_at=now,
    )
    db.add(promo)

    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise AppError(
            code="CONFLICT",
            message="Promo code already exists.",
            status_code=409,
            details={"code": payload.code},
        ) from exc

    db.add(
        AuditLog(
            actor_id=admin_user.id,
            action="PROMO_CREATE",
            entity_type="PROMO",
            entity_id=str(promo.id),
            before_payload=None,
            after_payload=_promo_audit_snapshot(promo),
            created_at=now,
        )
    )
    db.commit()
    db.refresh(promo)
    return promo


def update_promo(
    db: Session,
    admin_user: User,
    promo_id: uuid.UUID,
    payload: PromoUpdateRequest,
) -> Promo:
    """Update an existing promo under row lock and record PROMO_UPDATE in audit_logs."""
    promo = db.scalar(
        select(Promo)
        .where(Promo.id == promo_id)
        .with_for_update()
    )
    if promo is None:
        raise AppError(
            code="NOT_FOUND",
            message="Promo not found.",
            status_code=404,
        )

    if payload.quota < promo.used:
        raise AppError(
            code="VALIDATION_ERROR",
            message="Promo quota cannot be set lower than already-consumed count (`used`).",
            status_code=422,
            details={"quota": payload.quota, "used": promo.used},
        )

    if payload.code.lower() != promo.code.lower():
        conflict = db.scalar(
            select(Promo.id).where(
                func.lower(Promo.code) == payload.code.lower(),
                Promo.id != promo.id,
            )
        )
        if conflict is not None:
            raise AppError(
                code="CONFLICT",
                message="Promo code already exists.",
                status_code=409,
                details={"code": payload.code},
            )

    before_snapshot = _promo_audit_snapshot(promo)
    now = clock.now()

    promo.code = payload.code
    promo.discount_type = payload.discount_type
    promo.value = payload.value
    promo.max_discount = payload.max_discount
    promo.min_spend = payload.min_spend
    promo.quota = payload.quota
    promo.valid_from = payload.valid_from
    promo.valid_to = payload.valid_to
    promo.active = payload.active
    promo.updated_at = now

    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise AppError(
            code="CONFLICT",
            message="Promo code already exists.",
            status_code=409,
            details={"code": payload.code},
        ) from exc

    db.add(
        AuditLog(
            actor_id=admin_user.id,
            action="PROMO_UPDATE",
            entity_type="PROMO",
            entity_id=str(promo.id),
            before_payload=before_snapshot,
            after_payload=_promo_audit_snapshot(promo),
            created_at=now,
        )
    )
    db.commit()
    db.refresh(promo)
    return promo


def soft_delete_promo(
    db: Session,
    admin_user: User,
    promo_id: uuid.UUID,
) -> Promo:
    """Soft-delete a promo (`active = False`) and record PROMO_DELETE in audit_logs."""
    promo = db.get(Promo, promo_id)
    if promo is None:
        raise AppError(
            code="NOT_FOUND",
            message="Promo not found.",
            status_code=404,
        )

    before_snapshot = _promo_audit_snapshot(promo)
    now = clock.now()
    promo.active = False
    promo.updated_at = now

    db.add(
        AuditLog(
            actor_id=admin_user.id,
            action="PROMO_DELETE",
            entity_type="PROMO",
            entity_id=str(promo.id),
            before_payload=before_snapshot,
            after_payload=_promo_audit_snapshot(promo),
            created_at=now,
        )
    )
    db.commit()
    db.refresh(promo)
    return promo
