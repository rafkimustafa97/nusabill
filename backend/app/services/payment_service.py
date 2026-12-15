"""Fake payment gateway modes, idempotency enforcement (BR-02), and HMAC callbacks (BR-11..16)."""

from datetime import datetime, timezone
import hashlib
import hmac
from typing import Any
import uuid

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.core.bug_flags import BugFlag, is_bug_enabled
from app.core.clock import clock
from app.core.config import get_settings
from app.core.errors import AppError
from app.core.payment_mode import FakePaymentMode, payment_gateway_state
from app.models.billing import AuditLog
from app.models.catalog import Promo
from app.models.enums import (
    LedgerRefType,
    LedgerType,
    OrderStatus,
    PaymentAttemptStatus,
    PaymentMethodType,
    PaymentProvider,
    PaymentPurpose,
)
from app.models.order import Order
from app.models.payment import PaymentAttempt, PaymentEvent
from app.models.user import User
from app.schemas.order import OrderPayResponse
from app.schemas.payment import (
    OrderPayRequest,
    PaymentCallbackRequest,
    PaymentCallbackResponse,
)
from app.services.invoice_service import ensure_invoice_for_paid_order_in_tx
from app.services.order_state import (
    TransitionActor,
    actor_from_role,
    apply_order_transition,
    validate_order_transition,
)
from app.services.promo_service import (
    consume_promo_on_payment_in_tx,
    validate_promo_for_order,
)
from app.services.wallet_service import debit_wallet_in_tx, ensure_user_wallet

TERMINAL_ATTEMPT_STATUSES = frozenset(
    {
        PaymentAttemptStatus.PAID,
        PaymentAttemptStatus.FAILED,
        PaymentAttemptStatus.EXPIRED,
        PaymentAttemptStatus.CANCELLED,
        PaymentAttemptStatus.REFUNDED,
    }
)


def _as_utc(dt: datetime) -> datetime:
    """Normalize naive or aware datetime to UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def compute_webhook_signature(raw_body: bytes, secret: str | None = None) -> str:
    """Compute HMAC-SHA256 hex signature over raw webhook request body bytes."""
    signing_secret = secret if secret is not None else get_settings().webhook_secret
    return hmac.new(
        signing_secret.encode("utf-8"),
        raw_body,
        hashlib.sha256,
    ).hexdigest()


def verify_webhook_signature(raw_body: bytes, signature_header: str | None) -> bool:
    """Verify `X-Webhook-Signature` header in constant time (supports `<hex>` or `sha256=<hex>`)."""
    if signature_header is None:
        return False
    candidate = signature_header.strip()
    if not candidate:
        return False
    if candidate.lower().startswith("sha256="):
        candidate = candidate[7:].strip()

    expected = compute_webhook_signature(raw_body)
    return hmac.compare_digest(candidate.lower(), expected.lower())


def validate_required_idempotency_key(raw_key: str | None) -> str:
    """Enforce mandatory non-empty `Idempotency-Key` header (1..128 chars)."""
    if raw_key is None or not raw_key.strip():
        raise AppError(
            code="VALIDATION_ERROR",
            message="Idempotency-Key header is required.",
            status_code=422,
            details={"header": "Idempotency-Key"},
        )
    cleaned = raw_key.strip()
    if len(cleaned) > 128:
        raise AppError(
            code="VALIDATION_ERROR",
            message="Idempotency-Key must not exceed 128 characters.",
            status_code=422,
            details={"header": "Idempotency-Key"},
        )
    return cleaned


def _canonical_pay_payload(
    order_id: uuid.UUID,
    pay_request: OrderPayRequest | None,
) -> dict[str, Any]:
    """Build deterministic request fingerprint stored in `payment_attempts.request_payload`."""
    return {
        "order_id": str(order_id),
        "method": "WALLET",
        "note": pay_request.note if pay_request is not None else None,
    }


def _cancel_stale_pending_attempts(
    db: Session,
    *,
    order_id: uuid.UUID,
    now: datetime,
) -> None:
    """BR-16: Cancel any prior PENDING attempts on the order when starting a new attempt."""
    db.execute(
        update(PaymentAttempt)
        .where(
            PaymentAttempt.order_id == order_id,
            PaymentAttempt.status == PaymentAttemptStatus.PENDING,
        )
        .values(status=PaymentAttemptStatus.CANCELLED, updated_at=now)
    )


def execute_order_wallet_payment(
    db: Session,
    current_user: User,
    order_id: uuid.UUID,
    *,
    idempotency_key: str | None,
    pay_request: OrderPayRequest | None = None,
) -> OrderPayResponse:
    """Execute `POST /orders/{id}/pay` honoring mandatory Idempotency-Key and fake gateway mode."""
    from app.services.order_service import _assert_order_access, serialize_order

    resolved_key = validate_required_idempotency_key(idempotency_key)

    order = db.scalar(
        select(Order)
        .options(selectinload(Order.items))
        .where(Order.id == order_id)
        .with_for_update()
    )
    order = _assert_order_access(order, current_user)
    canonical_req = _canonical_pay_payload(order.id, pay_request)

    # BR-02: Check existing idempotent attempt for the order owner BEFORE mutating anything
    existing_attempt = db.scalar(
        select(PaymentAttempt).where(
            PaymentAttempt.user_id == order.user_id,
            PaymentAttempt.idempotency_key == resolved_key,
        )
    )
    # BUG_INJECTION: BUG_DOUBLE_CHARGE — ignore Idempotency-Key and charge wallet again on retry (violates BR-02)
    double_charge_bug = is_bug_enabled(BugFlag.BUG_DOUBLE_CHARGE)
    if existing_attempt is not None and not double_charge_bug:
        if (
            existing_attempt.purpose != PaymentPurpose.ORDER
            or existing_attempt.order_id != order.id
            or existing_attempt.request_payload != canonical_req
        ):
            raise AppError(
                code="IDEMPOTENCY_CONFLICT",
                message="Idempotency-Key was already used with a different payment payload.",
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

    stored_idempotency_key = (
        f"{resolved_key[:110]}#dup-{uuid.uuid4().hex[:8]}"
        if (double_charge_bug and existing_attempt is not None)
        else resolved_key
    )
    already_paid_duplicate = (
        double_charge_bug
        and existing_attempt is not None
        and order.status == OrderStatus.PAID
    )

    # Also protect against cross-user / same-user key collision if current_user != order.user_id
    # (already scoped per `order.user_id` per uq_payment_attempts_user_idempotency_key).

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
    if not already_paid_duplicate:
        validate_order_transition(order.status, OrderStatus.PAID, actor)

    mode = payment_gateway_state.get_mode()

    # Special case: 100% discount (`orders.total == 0`)
    if order.total == 0:
        wallet = ensure_user_wallet(db, order.user_id)
        if mode in (FakePaymentMode.FAIL, FakePaymentMode.TIMEOUT):
            return OrderPayResponse(
                order=serialize_order(order),
                attempt_id=None,
                attempt_status=PaymentAttemptStatus.FAILED,
                amount=0,
                fee=0,
                wallet_balance=wallet.balance,
            )
        if not already_paid_duplicate:
            consume_promo_on_payment_in_tx(db, order=order, now=now)
            apply_order_transition(order, OrderStatus.PAID, actor)
            order.paid_at = now
            order.updated_at = now
            ensure_invoice_for_paid_order_in_tx(db, order=order, issued_at=now)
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

    # BR-16: Cancel any prior PENDING attempts on this order before creating a new attempt
    _cancel_stale_pending_attempts(db, order_id=order.id, now=now)

    provider_ref = f"FAKE-PAY-{uuid.uuid4().hex[:12].upper()}"

    if mode in (FakePaymentMode.FAIL, FakePaymentMode.TIMEOUT):
        wallet = ensure_user_wallet(db, order.user_id)
        event_type = (
            "payment.failed" if mode == FakePaymentMode.FAIL else "payment.timeout"
        )
        proc_res = (
            "SIMULATED_FAIL" if mode == FakePaymentMode.FAIL else "SIMULATED_TIMEOUT"
        )
        attempt = PaymentAttempt(
            purpose=PaymentPurpose.ORDER,
            order_id=order.id,
            user_id=order.user_id,
            method_type=PaymentMethodType.WALLET,
            channel="WALLET",
            provider=PaymentProvider.FAKE,
            provider_ref=provider_ref,
            amount=order.total,
            fee=0,
            paid_amount=None,
            status=PaymentAttemptStatus.FAILED,
            expires_at=order.expires_at,
            paid_at=None,
            idempotency_key=stored_idempotency_key,
            request_payload=canonical_req,
            response_payload={
                "gateway_mode": mode.value,
                "retriable": True,
            },
            created_at=now,
            updated_at=now,
        )
        db.add(attempt)
        db.flush()

        db.add(
            PaymentEvent(
                attempt_id=attempt.id,
                provider=PaymentProvider.FAKE,
                provider_event_id=f"fake-evt-{uuid.uuid4().hex}",
                event_type=event_type,
                amount=order.total,
                raw_payload={
                    "attempt_id": str(attempt.id),
                    "provider_ref": provider_ref,
                    "mode": mode.value,
                    "status": PaymentAttemptStatus.FAILED.value,
                },
                signature_valid=True,
                received_at=now,
                processed_at=now,
                processing_result=proc_res,
                created_at=now,
            )
        )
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

    if mode == FakePaymentMode.DELAYED_CALLBACK:
        # Pre-check promo eligibility (without consuming `used`) and wallet balance (without debiting)
        if order.promo_id is not None:
            promo = db.get(Promo, order.promo_id)
            validate_promo_for_order(promo, subtotal=order.subtotal, now=now)

        wallet = ensure_user_wallet(db, order.user_id)
        if wallet.balance < order.total:
            raise AppError(
                code="INSUFFICIENT_BALANCE",
                message="Insufficient wallet balance.",
                status_code=409,
                details={
                    "available_balance": wallet.balance,
                    "required_amount": order.total,
                },
            )

        attempt = PaymentAttempt(
            purpose=PaymentPurpose.ORDER,
            order_id=order.id,
            user_id=order.user_id,
            method_type=PaymentMethodType.WALLET,
            channel="WALLET",
            provider=PaymentProvider.FAKE,
            provider_ref=provider_ref,
            amount=order.total,
            fee=0,
            paid_amount=None,
            status=PaymentAttemptStatus.PENDING,
            expires_at=order.expires_at,
            paid_at=None,
            idempotency_key=stored_idempotency_key,
            request_payload=canonical_req,
            response_payload={
                "gateway_mode": mode.value,
                "provider_ref": provider_ref,
            },
            created_at=now,
            updated_at=now,
        )
        db.add(attempt)
        db.flush()

        db.add(
            PaymentEvent(
                attempt_id=attempt.id,
                provider=PaymentProvider.FAKE,
                provider_event_id=f"fake-evt-{uuid.uuid4().hex}",
                event_type="payment.pending",
                amount=order.total,
                raw_payload={
                    "attempt_id": str(attempt.id),
                    "provider_ref": provider_ref,
                    "mode": mode.value,
                    "status": PaymentAttemptStatus.PENDING.value,
                },
                signature_valid=True,
                received_at=now,
                processed_at=now,
                processing_result="AWAITING_CALLBACK",
                created_at=now,
            )
        )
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

    # Mode SUCCESS: atomic lock order `1. Order -> 2. Promo -> 3. Wallet`
    if not already_paid_duplicate:
        consume_promo_on_payment_in_tx(db, order=order, now=now)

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
        provider_ref=provider_ref,
        amount=order.total,
        fee=0,
        paid_amount=order.total,
        status=PaymentAttemptStatus.PAID,
        expires_at=None,
        paid_at=now,
        idempotency_key=stored_idempotency_key,
        request_payload=canonical_req,
        response_payload={
            "gateway_mode": mode.value,
            "paid_amount": order.total,
        },
        created_at=now,
        updated_at=now,
    )
    db.add(attempt)
    db.flush()

    db.add(
        PaymentEvent(
            attempt_id=attempt.id,
            provider=PaymentProvider.FAKE,
            provider_event_id=f"fake-evt-{uuid.uuid4().hex}",
            event_type="payment.paid",
            amount=order.total,
            raw_payload={
                "attempt_id": str(attempt.id),
                "provider_ref": provider_ref,
                "mode": mode.value,
                "status": PaymentAttemptStatus.PAID.value,
                "amount": order.total,
            },
            signature_valid=True,
            received_at=now,
            processed_at=now,
            processing_result="PROCESSED_PAID",
            created_at=now,
        )
    )

    if not already_paid_duplicate:
        apply_order_transition(order, OrderStatus.PAID, actor)
        order.paid_at = now
    order.updated_at = now
    ensure_invoice_for_paid_order_in_tx(db, order=order, issued_at=now)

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


def _locate_callback_attempt(
    db: Session,
    payload: PaymentCallbackRequest,
) -> PaymentAttempt | None:
    """Find payment attempt referenced by `attempt_id` or `provider_ref`."""
    if payload.attempt_id is not None:
        return db.get(PaymentAttempt, payload.attempt_id)
    if payload.provider_ref is not None and payload.provider_ref.strip():
        return db.scalar(
            select(PaymentAttempt).where(
                PaymentAttempt.provider == PaymentProvider.FAKE,
                PaymentAttempt.provider_ref == payload.provider_ref.strip(),
            )
        )
    return None


def process_fake_gateway_callback(
    db: Session,
    *,
    raw_body: bytes,
    signature_header: str | None,
    payload: PaymentCallbackRequest,
) -> PaymentCallbackResponse:
    """Verify HMAC signature, persist `payment_events` forensically, and settle idempotently."""
    now = clock.now()
    sig_valid = verify_webhook_signature(raw_body, signature_header)
    raw_dict = payload.model_dump(mode="json")

    attempt_preview = _locate_callback_attempt(db, payload)

    # BR-13: Invalid signature MUST be logged in `payment_events`, mutate nothing, and return 401
    if not sig_valid:
        existing_bad = db.scalar(
            select(PaymentEvent).where(
                PaymentEvent.provider == PaymentProvider.FAKE,
                PaymentEvent.provider_event_id == payload.provider_event_id,
            )
        )
        if existing_bad is None:
            bad_event = PaymentEvent(
                attempt_id=attempt_preview.id if attempt_preview is not None else None,
                provider=PaymentProvider.FAKE,
                provider_event_id=payload.provider_event_id,
                event_type=payload.event_type,
                amount=payload.amount,
                raw_payload=raw_dict,
                signature_valid=False,
                received_at=now,
                processed_at=now,
                processing_result="REJECTED_INVALID_SIGNATURE",
                created_at=now,
            )
            db.add(bad_event)
            try:
                db.commit()
            except IntegrityError:
                db.rollback()

        raise AppError(
            code="WEBHOOK_SIGNATURE_INVALID",
            message="Webhook HMAC signature verification failed.",
            status_code=401,
        )

    # BR-11: Deduplicate already-received event by (provider, provider_event_id)
    existing_event = db.scalar(
        select(PaymentEvent).where(
            PaymentEvent.provider == PaymentProvider.FAKE,
            PaymentEvent.provider_event_id == payload.provider_event_id,
        )
    )
    if existing_event is not None:
        linked_order = (
            db.get(Order, attempt_preview.order_id)
            if attempt_preview is not None and attempt_preview.order_id is not None
            else None
        )
        return PaymentCallbackResponse(
            event_id=existing_event.id,
            provider_event_id=payload.provider_event_id,
            duplicate=True,
            processing_result=existing_event.processing_result or "DUPLICATE_EVENT",
            attempt_id=attempt_preview.id if attempt_preview is not None else None,
            attempt_status=attempt_preview.status if attempt_preview is not None else None,
            order_id=linked_order.id if linked_order is not None else None,
            order_status=linked_order.status if linked_order is not None else None,
        )

    event = PaymentEvent(
        attempt_id=attempt_preview.id if attempt_preview is not None else None,
        provider=PaymentProvider.FAKE,
        provider_event_id=payload.provider_event_id,
        event_type=payload.event_type,
        amount=payload.amount,
        raw_payload=raw_dict,
        signature_valid=True,
        received_at=now,
        processed_at=None,
        processing_result=None,
        created_at=now,
    )
    db.add(event)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        winner = db.scalar(
            select(PaymentEvent).where(
                PaymentEvent.provider == PaymentProvider.FAKE,
                PaymentEvent.provider_event_id == payload.provider_event_id,
            )
        )
        assert winner is not None
        return PaymentCallbackResponse(
            event_id=winner.id,
            provider_event_id=payload.provider_event_id,
            duplicate=True,
            processing_result=winner.processing_result or "DUPLICATE_EVENT",
            attempt_id=attempt_preview.id if attempt_preview is not None else None,
            attempt_status=attempt_preview.status if attempt_preview is not None else None,
            order_id=attempt_preview.order_id if attempt_preview is not None else None,
            order_status=None,
        )

    if attempt_preview is None:
        event.processed_at = now
        event.processing_result = "UNKNOWN_ATTEMPT"
        db.commit()
        return PaymentCallbackResponse(
            event_id=event.id,
            provider_event_id=payload.provider_event_id,
            duplicate=False,
            processing_result="UNKNOWN_ATTEMPT",
            attempt_id=None,
            attempt_status=None,
            order_id=None,
            order_status=None,
        )

    # Lock Order first (if ORDER attempt), then lock PaymentAttempt (`Order -> Attempt -> Promo -> Wallet`)
    order: Order | None = None
    if attempt_preview.order_id is not None:
        order = db.scalar(
            select(Order)
            .where(Order.id == attempt_preview.order_id)
            .with_for_update()
        )

    attempt = db.scalar(
        select(PaymentAttempt)
        .where(PaymentAttempt.id == attempt_preview.id)
        .with_for_update()
    )
    assert attempt is not None

    # BR-12: Status must never move backward once terminal
    if attempt.status in TERMINAL_ATTEMPT_STATUSES:
        result_code = f"IGNORED_TERMINAL_{attempt.status.value}"
        event.processed_at = now
        event.processing_result = result_code
        db.commit()
        return PaymentCallbackResponse(
            event_id=event.id,
            provider_event_id=payload.provider_event_id,
            duplicate=False,
            processing_result=result_code,
            attempt_id=attempt.id,
            attempt_status=attempt.status,
            order_id=order.id if order is not None else None,
            order_status=order.status if order is not None else None,
        )

    if payload.status == PaymentAttemptStatus.PENDING:
        event.processed_at = now
        event.processing_result = "NOOP_STILL_PENDING"
        db.commit()
        return PaymentCallbackResponse(
            event_id=event.id,
            provider_event_id=payload.provider_event_id,
            duplicate=False,
            processing_result="NOOP_STILL_PENDING",
            attempt_id=attempt.id,
            attempt_status=attempt.status,
            order_id=order.id if order is not None else None,
            order_status=order.status if order is not None else None,
        )

    if payload.status in (
        PaymentAttemptStatus.FAILED,
        PaymentAttemptStatus.CANCELLED,
        PaymentAttemptStatus.EXPIRED,
    ):
        attempt.status = payload.status
        attempt.updated_at = now
        result_code = f"ATTEMPT_{payload.status.value}"
        event.processed_at = now
        event.processing_result = result_code
        db.commit()
        return PaymentCallbackResponse(
            event_id=event.id,
            provider_event_id=payload.provider_event_id,
            duplicate=False,
            processing_result=result_code,
            attempt_id=attempt.id,
            attempt_status=attempt.status,
            order_id=order.id if order is not None else None,
            order_status=order.status if order is not None else None,
        )

    # Handle transition to PAID
    if payload.status == PaymentAttemptStatus.PAID:
        assert order is not None
        if (
            order.status == OrderStatus.PENDING_PAYMENT
            and order.expires_at is not None
            and _as_utc(order.expires_at) <= now
        ):
            apply_order_transition(order, OrderStatus.EXPIRED, TransitionActor.SYSTEM)
            order.updated_at = now

        if order.status != OrderStatus.PENDING_PAYMENT:
            attempt.status = (
                PaymentAttemptStatus.EXPIRED
                if order.status == OrderStatus.EXPIRED
                else PaymentAttemptStatus.CANCELLED
            )
            attempt.updated_at = now
            if order.status == OrderStatus.EXPIRED:
                db.add(
                    AuditLog(
                        actor_id=None,
                        action="LATE_CALLBACK_ON_EXPIRED_ORDER",
                        entity_type="ORDER",
                        entity_id=str(order.id),
                        before_payload={"order_status": order.status.value},
                        after_payload={"attempt_id": str(attempt.id)},
                        created_at=now,
                    )
                )
            result_code = f"ORDER_NOT_PAYABLE_{order.status.value}"
            event.processed_at = now
            event.processing_result = result_code
            db.commit()
            return PaymentCallbackResponse(
                event_id=event.id,
                provider_event_id=payload.provider_event_id,
                duplicate=False,
                processing_result=result_code,
                attempt_id=attempt.id,
                attempt_status=attempt.status,
                order_id=order.id,
                order_status=order.status,
            )

        # Execute promo quota consumption + wallet debit inside a SAVEPOINT so `event` survives failures
        try:
            with db.begin_nested():
                consume_promo_on_payment_in_tx(db, order=order, now=now)
                debit_wallet_in_tx(
                    db,
                    user_id=order.user_id,
                    amount=order.total,
                    ledger_type=LedgerType.PURCHASE,
                    ref_type=LedgerRefType.ORDER,
                    ref_id=order.id,
                    description=f"Delayed callback wallet payment for order {order.id}",
                    now=now,
                )
        except AppError as exc:
            attempt.status = PaymentAttemptStatus.FAILED
            attempt.updated_at = now
            result_code = f"SETTLEMENT_FAILED_{exc.code}"
            event.processed_at = now
            event.processing_result = result_code
            db.commit()
            return PaymentCallbackResponse(
                event_id=event.id,
                provider_event_id=payload.provider_event_id,
                duplicate=False,
                processing_result=result_code,
                attempt_id=attempt.id,
                attempt_status=attempt.status,
                order_id=order.id,
                order_status=order.status,
            )

        paid_amt = payload.amount if payload.amount is not None else attempt.amount
        attempt.status = PaymentAttemptStatus.PAID
        attempt.paid_amount = paid_amt
        attempt.paid_at = now
        attempt.updated_at = now

        apply_order_transition(order, OrderStatus.PAID, TransitionActor.SYSTEM)
        order.paid_at = now
        order.updated_at = now
        ensure_invoice_for_paid_order_in_tx(db, order=order, issued_at=now)

        event.processed_at = now
        event.processing_result = "PROCESSED_PAID"
        db.commit()
        return PaymentCallbackResponse(
            event_id=event.id,
            provider_event_id=payload.provider_event_id,
            duplicate=False,
            processing_result="PROCESSED_PAID",
            attempt_id=attempt.id,
            attempt_status=attempt.status,
            order_id=order.id,
            order_status=order.status,
        )

    event.processed_at = now
    event.processing_result = f"UNSUPPORTED_CALLBACK_STATUS_{payload.status.value}"
    db.commit()
    return PaymentCallbackResponse(
        event_id=event.id,
        provider_event_id=payload.provider_event_id,
        duplicate=False,
        processing_result=event.processing_result,
        attempt_id=attempt.id,
        attempt_status=attempt.status,
        order_id=order.id if order is not None else None,
        order_status=order.status if order is not None else None,
    )
