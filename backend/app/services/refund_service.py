"""Refund request, 7-day window check (BR-05), CS limit (BR-06), SoD (BR-23), and audit service."""

from datetime import datetime, timedelta, timezone
import math
from typing import Any
import uuid

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.bug_flags import BugFlag, is_bug_enabled
from app.core.clock import clock
from app.core.errors import AppError
from app.models.billing import AuditLog, Refund
from app.models.enums import (
    LedgerRefType,
    LedgerType,
    OrderStatus,
    RefundDestination,
    RefundStatus,
    UserRole,
)
from app.models.order import Order
from app.models.user import User
from app.schemas.billing import (
    RefundApproveRequest,
    RefundCreateRequest,
    RefundListResponse,
    RefundRejectRequest,
    RefundResponse,
)
from app.services.order_state import (
    actor_from_role,
    apply_order_transition,
    validate_order_transition,
)
from app.services.promo_service import release_promo_on_refund_in_tx
from app.services.wallet_service import credit_wallet_in_tx

REFUND_WINDOW_DAYS = 7
REFUND_MAX_WINDOW = timedelta(days=REFUND_WINDOW_DAYS)
CS_REFUND_APPROVAL_LIMIT = 500_000


def _as_utc(dt: datetime) -> datetime:
    """Normalize naive or aware datetime to UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def serialize_refund(refund: Refund, *, owner_user_id: uuid.UUID) -> RefundResponse:
    """Serialize a `Refund` ORM row paired with its owning customer `user_id`."""
    return RefundResponse(
        id=refund.id,
        order_id=refund.order_id,
        user_id=owner_user_id,
        requested_by=refund.requested_by,
        amount=refund.amount,
        reason=refund.reason,
        decision_reason=refund.decision_reason,
        status=refund.status,
        refund_destination=refund.refund_destination,
        decided_by=refund.decided_by,
        decided_at=refund.decided_at,
        created_at=refund.created_at,
        updated_at=refund.updated_at,
    )


def _refund_audit_snapshot(refund: Refund, order_status: OrderStatus) -> dict[str, Any]:
    """Build immutable JSON snapshot of refund and order state for `audit_logs` (BR-10)."""
    return {
        "order_id": str(refund.order_id),
        "order_status": order_status.value,
        "requested_by": str(refund.requested_by),
        "amount": refund.amount,
        "reason": refund.reason,
        "status": refund.status.value,
        "refund_destination": refund.refund_destination.value,
        "decision_reason": refund.decision_reason,
        "decided_by": str(refund.decided_by) if refund.decided_by is not None else None,
        "decided_at": (
            _as_utc(refund.decided_at).isoformat()
            if refund.decided_at is not None
            else None
        ),
    }


def _enforce_cs_refund_approval_limit(staff_user: User, refund_amount: int) -> None:
    """Enforce BR-06: CS can only approve refunds up to Rp500,000; higher requires ADMIN."""
    # BUG_INJECTION: BUG_CS_REFUND_LIMIT — ignore Rp500,000 approval cap for CS (violates BR-06)
    if is_bug_enabled(BugFlag.BUG_CS_REFUND_LIMIT):
        return
    if staff_user.role == UserRole.CS and refund_amount > CS_REFUND_APPROVAL_LIMIT:
        raise AppError(
            code="REFUND_LIMIT_EXCEEDED",
            message="CS can only approve refunds up to Rp500,000.",
            status_code=403,
            details={
                "amount": refund_amount,
                "cs_limit": CS_REFUND_APPROVAL_LIMIT,
                "role": staff_user.role.value,
            },
        )


def _enforce_segregation_of_duties(staff_user: User, refund: Refund) -> None:
    """Enforce BR-23: approver or rejector must not be the same user who requested the refund."""
    if staff_user.id == refund.requested_by:
        raise AppError(
            code="FORBIDDEN",
            message="Refund reviewer cannot be the same user who requested the refund.",
            status_code=403,
            details={
                "refund_id": str(refund.id),
                "requested_by": str(refund.requested_by),
                "decided_by": str(staff_user.id),
            },
        )


def _lock_order_and_refund_for_decision(
    db: Session,
    refund_id: uuid.UUID,
) -> tuple[Order, Refund]:
    """Acquire row locks in strict global order `1. Order (FOR UPDATE) -> 2. Refund (FOR UPDATE)`."""
    order_id = db.scalar(select(Refund.order_id).where(Refund.id == refund_id))
    if order_id is None:
        raise AppError(
            code="NOT_FOUND",
            message="Refund not found.",
            status_code=404,
        )

    order = db.scalar(
        select(Order).where(Order.id == order_id).with_for_update()
    )
    refund = db.scalar(
        select(Refund).where(Refund.id == refund_id).with_for_update()
    )
    if order is None or refund is None:
        raise AppError(
            code="NOT_FOUND",
            message="Refund not found.",
            status_code=404,
        )
    return order, refund


def request_order_refund(
    db: Session,
    current_user: User,
    order_id: uuid.UUID,
    payload: RefundCreateRequest,
) -> RefundResponse:
    """Create a refund request for a PAID or COMPLETED order within 7 days of `paid_at` (BR-05)."""
    from app.services.order_service import _assert_order_access

    order = db.scalar(
        select(Order).where(Order.id == order_id).with_for_update()
    )
    order = _assert_order_access(order, current_user)

    existing_refund = db.scalar(
        select(Refund).where(Refund.order_id == order.id)
    )
    if (
        order.status == OrderStatus.REFUND_REQUESTED
        or (existing_refund is not None and existing_refund.status == RefundStatus.REQUESTED)
    ):
        raise AppError(
            code="REFUND_ALREADY_EXISTS",
            message="An active refund request already exists for this order.",
            status_code=409,
            details={"order_id": str(order.id)},
        )

    actor = actor_from_role(current_user.role)
    validate_order_transition(order.status, OrderStatus.REFUND_REQUESTED, actor)

    if existing_refund is not None:
        raise AppError(
            code="INVALID_STATE_TRANSITION",
            message="Order has already exhausted its single lifecycle refund.",
            status_code=409,
            details={
                "order_id": str(order.id),
                "prior_refund_status": existing_refund.status.value,
            },
        )

    if order.paid_at is None:
        raise AppError(
            code="INVALID_STATE_TRANSITION",
            message="Order has no recorded payment timestamp.",
            status_code=409,
            details={"order_id": str(order.id)},
        )

    now = clock.now()
    paid_at_utc = _as_utc(order.paid_at)
    if now - paid_at_utc > REFUND_MAX_WINDOW:
        raise AppError(
            code="REFUND_WINDOW_EXPIRED",
            message="Refund request window of 7 days since payment has expired.",
            status_code=422,
            details={
                "order_id": str(order.id),
                "paid_at": paid_at_utc.isoformat(),
                "evaluated_at": now.isoformat(),
                "max_window_days": REFUND_WINDOW_DAYS,
            },
        )

    if order.total <= 0:
        raise AppError(
            code="VALIDATION_ERROR",
            message="Orders with total Rp0 cannot be refunded.",
            status_code=422,
            details={"order_id": str(order.id), "total": order.total},
        )

    apply_order_transition(order, OrderStatus.REFUND_REQUESTED, actor)
    order.updated_at = now

    refund = Refund(
        order_id=order.id,
        requested_by=current_user.id,
        amount=order.total,
        reason=payload.reason,
        decision_reason=None,
        status=RefundStatus.REQUESTED,
        refund_destination=RefundDestination.WALLET,
        decided_by=None,
        decided_at=None,
        created_at=now,
        updated_at=now,
    )
    db.add(refund)

    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise AppError(
            code="REFUND_ALREADY_EXISTS",
            message="A refund record already exists for this order.",
            status_code=409,
            details={"order_id": str(order.id)},
        ) from exc

    db.refresh(refund)
    return serialize_refund(refund, owner_user_id=order.user_id)


def get_refund_detail(
    db: Session,
    current_user: User,
    refund_id: uuid.UUID,
) -> RefundResponse:
    """Return single refund detail enforcing BR-07 customer isolation."""
    row = db.execute(
        select(Refund, Order.user_id)
        .join(Order, Refund.order_id == Order.id)
        .where(Refund.id == refund_id)
    ).first()
    if row is None:
        raise AppError(
            code="NOT_FOUND",
            message="Refund not found.",
            status_code=404,
        )

    refund, owner_user_id = row
    if current_user.role == UserRole.CUSTOMER and owner_user_id != current_user.id:
        raise AppError(
            code="NOT_FOUND",
            message="Refund not found.",
            status_code=404,
        )
    return serialize_refund(refund, owner_user_id=owner_user_id)


def list_refunds(
    db: Session,
    current_user: User,
    *,
    status: RefundStatus | None = None,
    order_id: uuid.UUID | None = None,
    customer_id: uuid.UUID | None = None,
    page: int = 1,
    page_size: int = 20,
) -> RefundListResponse:
    """List paginated refunds (own order refunds for CUSTOMER; all refunds for CS/ADMIN)."""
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
    if current_user.role == UserRole.CUSTOMER:
        if customer_id is not None and customer_id != current_user.id:
            raise AppError(
                code="FORBIDDEN",
                message="CUSTOMER cannot filter refunds belonging to other users.",
                status_code=403,
            )
        filters.append(Order.user_id == current_user.id)
    elif customer_id is not None:
        filters.append(Order.user_id == customer_id)

    if status is not None:
        filters.append(Refund.status == status)

    if order_id is not None:
        filters.append(Refund.order_id == order_id)

    total = int(
        db.scalar(
            select(func.count(Refund.id))
            .select_from(Refund)
            .join(Order, Refund.order_id == Order.id)
            .where(*filters)
        )
        or 0
    )
    total_pages = math.ceil(total / page_size) if total > 0 else 0

    rows = db.execute(
        select(Refund, Order.user_id)
        .join(Order, Refund.order_id == Order.id)
        .where(*filters)
        .order_by(Refund.created_at.desc(), Refund.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    return RefundListResponse(
        items=[
            serialize_refund(refund, owner_user_id=owner_user_id)
            for refund, owner_user_id in rows
        ],
        page=page,
        page_size=page_size,
        total=total,
        total_pages=total_pages,
    )


def approve_refund(
    db: Session,
    staff_user: User,
    refund_id: uuid.UUID,
    payload: RefundApproveRequest | None = None,
) -> RefundResponse:
    """Approve a REQUESTED refund atomically: credit wallet, restore promo quota, and log audit."""
    order, refund = _lock_order_and_refund_for_decision(db, refund_id)

    if refund.status != RefundStatus.REQUESTED:
        raise AppError(
            code="INVALID_STATE_TRANSITION",
            message=f"Cannot approve refund in {refund.status.value} status.",
            status_code=409,
            details={
                "refund_status": refund.status.value,
                "order_status": order.status.value,
            },
        )

    actor = actor_from_role(staff_user.role)
    validate_order_transition(order.status, OrderStatus.REFUNDED, actor)

    _enforce_segregation_of_duties(staff_user, refund)
    _enforce_cs_refund_approval_limit(staff_user, refund.amount)

    before_snapshot = _refund_audit_snapshot(refund, order.status)
    now = clock.now()

    # Global lock hierarchy: 1. Order -> 2. Refund -> 3. Promo -> 4. Wallet
    release_promo_on_refund_in_tx(db, promo_id=order.promo_id, now=now)
    credit_wallet_in_tx(
        db,
        user_id=order.user_id,
        amount=refund.amount,
        ledger_type=LedgerType.REFUND,
        ref_type=LedgerRefType.REFUND,
        ref_id=refund.id,
        description=f"Approved refund for order {order.id}",
        now=now,
    )

    apply_order_transition(order, OrderStatus.REFUNDED, actor)
    order.updated_at = now

    refund.status = RefundStatus.APPROVED
    refund.decision_reason = payload.reason if payload is not None else None
    refund.decided_by = staff_user.id
    refund.decided_at = now
    refund.updated_at = now

    db.add(
        AuditLog(
            actor_id=staff_user.id,
            action="REFUND_APPROVE",
            entity_type="REFUND",
            entity_id=str(refund.id),
            before_payload=before_snapshot,
            after_payload=_refund_audit_snapshot(refund, order.status),
            created_at=now,
        )
    )

    db.commit()
    db.refresh(refund)
    return serialize_refund(refund, owner_user_id=order.user_id)


def reject_refund(
    db: Session,
    staff_user: User,
    refund_id: uuid.UUID,
    payload: RefundRejectRequest,
) -> RefundResponse:
    """Reject a REQUESTED refund with mandatory reason into terminal REFUND_REJECTED state."""
    order, refund = _lock_order_and_refund_for_decision(db, refund_id)

    if refund.status != RefundStatus.REQUESTED:
        raise AppError(
            code="INVALID_STATE_TRANSITION",
            message=f"Cannot reject refund in {refund.status.value} status.",
            status_code=409,
            details={
                "refund_status": refund.status.value,
                "order_status": order.status.value,
            },
        )

    actor = actor_from_role(staff_user.role)
    validate_order_transition(order.status, OrderStatus.REFUND_REJECTED, actor)

    _enforce_segregation_of_duties(staff_user, refund)

    before_snapshot = _refund_audit_snapshot(refund, order.status)
    now = clock.now()

    apply_order_transition(order, OrderStatus.REFUND_REJECTED, actor)
    order.updated_at = now

    refund.status = RefundStatus.REJECTED
    refund.decision_reason = payload.reason
    refund.decided_by = staff_user.id
    refund.decided_at = now
    refund.updated_at = now

    db.add(
        AuditLog(
            actor_id=staff_user.id,
            action="REFUND_REJECT",
            entity_type="REFUND",
            entity_id=str(refund.id),
            before_payload=before_snapshot,
            after_payload=_refund_audit_snapshot(refund, order.status),
            created_at=now,
        )
    )

    db.commit()
    db.refresh(refund)
    return serialize_refund(refund, owner_user_id=order.user_id)
