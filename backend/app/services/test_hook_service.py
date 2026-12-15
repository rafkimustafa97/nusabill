"""Deterministic test-only reset, invariant-preserving scenario seed, and virtual clock services."""

from collections import OrderedDict
from datetime import datetime, timedelta
import uuid

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.bug_flags import bug_flags
from app.core.clock import clock
from app.core.errors import AppError
from app.core.payment_mode import payment_gateway_state
from app.core.security import hash_password
from app.models.billing import Invoice, Refund
from app.models.catalog import Product, Promo
from app.models.enums import (
    LedgerRefType,
    LedgerType,
    OrderStatus,
    PaymentAttemptStatus,
    PaymentMethodType,
    PaymentProvider,
    PaymentPurpose,
    RefundDestination,
    RefundStatus,
    UserRole,
    UserStatus,
)
from app.models.order import Order, OrderItem
from app.models.payment import PaymentAttempt
from app.models.user import User
from app.models.wallet import Wallet
from app.schemas.test_hooks import (
    BaselineUsersSummary,
    SeedOrderSpec,
    SeededOrderResult,
    SeededPromoResult,
    SeededUserResult,
    TestBugsRequest,
    TestBugsResponse,
    TestClockRequest,
    TestClockResponse,
    TestResetResponse,
    TestSeedRequest,
    TestSeedResponse,
)
from app.services.invoice_service import ensure_invoice_for_paid_order_in_tx
from app.services.order_service import ORDER_EXPIRY_MINUTES
from app.services.promo_service import calculate_promo_discount
from app.services.seed_service import (
    BASELINE_DEFAULT_PASSWORD,
    get_baseline_password_hash,
    seed_baseline_users,
    seed_catalog_products,
    seed_promos,
)
from app.services.wallet_service import (
    credit_wallet_in_tx,
    debit_wallet_in_tx,
    ensure_user_wallet,
)

PAID_AND_POST_PAID_STATUSES = frozenset(
    {
        OrderStatus.PAID,
        OrderStatus.PROCESSING,
        OrderStatus.COMPLETED,
        OrderStatus.REFUND_REQUESTED,
        OrderStatus.REFUNDED,
        OrderStatus.REFUND_REJECTED,
    }
)

REFUND_ORDER_STATUSES = frozenset(
    {
        OrderStatus.REFUND_REQUESTED,
        OrderStatus.REFUNDED,
        OrderStatus.REFUND_REJECTED,
    }
)


def update_virtual_clock(payload: TestClockRequest) -> TestClockResponse:
    """Set absolute UTC clock offset (`offset_seconds`) or shift relatively (`advance_seconds`)."""
    if payload.offset_seconds is not None:
        current_utc = clock.set_offset(payload.offset_seconds)
    else:
        assert payload.advance_seconds is not None
        current_utc = clock.advance(payload.advance_seconds)

    return TestClockResponse(
        offset_seconds=clock.offset_seconds,
        current_utc=current_utc,
    )


def get_bug_flags_state() -> TestBugsResponse:
    """Return effective, base-env, and runtime-override states of all 8 Phase 11 bug flags."""
    effective, env_defaults, runtime_overrides = bug_flags.snapshot()
    active = [name for name, enabled in effective.items() if enabled]
    return TestBugsResponse(
        flags=effective,
        active_flags=active,
        env_defaults=env_defaults,
        runtime_overrides=runtime_overrides,
    )


def update_bug_flags_state(payload: TestBugsRequest) -> TestBugsResponse:
    """Apply runtime bug flag overrides (or reset back to base env) and return updated snapshot."""
    bug_flags.update_overrides(payload.flags, reset_existing=payload.reset)
    return get_bug_flags_state()


def reset_and_seed_baseline(db: Session) -> TestResetResponse:
    """Reset runtime state, truncate all 14 business tables cleanly, and seed baseline data.

    Uses PostgreSQL `TRUNCATE ... RESTART IDENTITY CASCADE` under an advisory lock so row-level
    append-only triggers on `wallet_ledger`, `payment_events`, and `audit_logs` remain intact.
    """
    clock.reset()
    payment_gateway_state.reset()
    bug_flags.reset_runtime_overrides()

    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtext('nusabill:test_reset'))")
    )
    db.execute(
        text(
            "TRUNCATE TABLE "
            "audit_logs, invoices, order_items, orders, payment_attempts, "
            "payment_events, payment_method_config, products, promos, "
            "refresh_tokens, refunds, users, wallet_ledger, wallets "
            "RESTART IDENTITY CASCADE"
        )
    )
    db.commit()

    users_by_role = seed_baseline_users(db)
    products = seed_catalog_products(db)
    promos = seed_promos(db)
    now = clock.now()

    admin_user = users_by_role["admin"]
    cs_user = users_by_role["cs"]
    customer_user = users_by_role["customer"]

    return TestResetResponse(
        message="Database reset and baseline seed completed.",
        clock_offset_seconds=clock.offset_seconds,
        payment_mode=payment_gateway_state.get_mode(),
        users=BaselineUsersSummary(
            admin_id=admin_user.id,
            admin_email=admin_user.email,
            cs_id=cs_user.id,
            cs_email=cs_user.email,
            customer_id=customer_user.id,
            customer_email=customer_user.email,
            default_password=BASELINE_DEFAULT_PASSWORD,
        ),
        seeded_products=len(products),
        seeded_promos=len(promos),
        evaluated_at=now,
    )


def _fund_wallet_via_seed_topup_in_tx(
    db: Session,
    *,
    user_id: uuid.UUID,
    amount: int,
    now: datetime,
    description: str,
) -> Wallet:
    """Create a paired PAID TOPUP `PaymentAttempt` + `WalletLedger` credit keeping BR-09 intact."""
    attempt = PaymentAttempt(
        purpose=PaymentPurpose.TOPUP,
        order_id=None,
        user_id=user_id,
        method_type=PaymentMethodType.VA,
        channel="TEST_SEED_TOPUP",
        provider=PaymentProvider.FAKE,
        provider_ref=f"SEED-TOPUP-{uuid.uuid4().hex[:12].upper()}",
        amount=amount,
        fee=0,
        paid_amount=amount,
        status=PaymentAttemptStatus.PAID,
        expires_at=None,
        paid_at=now,
        idempotency_key=f"seed-topup-{uuid.uuid4()}",
        request_payload={"seed": True, "amount": amount},
        response_payload={"seed": True, "credited_amount": amount},
        created_at=now,
        updated_at=now,
    )
    db.add(attempt)
    db.flush()

    wallet, _ = credit_wallet_in_tx(
        db,
        user_id=user_id,
        amount=amount,
        ledger_type=LedgerType.TOPUP,
        ref_type=LedgerRefType.PAYMENT_ATTEMPT,
        ref_id=attempt.id,
        description=description,
        now=now,
    )
    return wallet


def _resolve_or_create_staff_reviewer_in_tx(
    db: Session,
    *,
    exclude_user_id: uuid.UUID,
    now: datetime,
) -> User:
    """Return a staff user (`ADMIN` or `CS`) distinct from `exclude_user_id` to satisfy BR-23."""
    existing_staff = db.scalar(
        select(User)
        .where(
            User.role.in_([UserRole.ADMIN, UserRole.CS]),
            User.id != exclude_user_id,
        )
        .order_by(User.created_at.asc())
    )
    if existing_staff is not None:
        return existing_staff

    reviewer = User(
        email=f"seed.reviewer.{uuid.uuid4().hex[:8]}@nusabill.test",
        password_hash=get_baseline_password_hash(),
        full_name="Seed Refund Reviewer",
        role=UserRole.ADMIN,
        status=UserStatus.ACTIVE,
        failed_login_count=0,
        locked_until=None,
        created_at=now,
        updated_at=now,
    )
    db.add(reviewer)
    db.flush()
    return reviewer


def _resolve_seed_customer(
    db: Session,
    spec: SeedOrderSpec,
    users_by_key: dict[str, User],
) -> User:
    """Locate target CUSTOMER for a seeded order by `customer_id`, `customer_email`, or `customer_key`."""
    customer: User | None = None
    if spec.customer_key is not None:
        customer = users_by_key.get(spec.customer_key)
        if customer is None:
            raise AppError(
                code="VALIDATION_ERROR",
                message=f"Unknown customer_key '{spec.customer_key}' in seed request.",
                status_code=422,
                details={"customer_key": spec.customer_key},
            )
    elif spec.customer_id is not None:
        customer = db.get(User, spec.customer_id)
    elif spec.customer_email is not None:
        customer = db.scalar(
            select(User).where(func.lower(User.email) == spec.customer_email.lower())
        )

    if customer is None:
        raise AppError(
            code="NOT_FOUND",
            message="Target customer for seeded order was not found.",
            status_code=404,
        )
    if customer.role != UserRole.CUSTOMER:
        raise AppError(
            code="VALIDATION_ERROR",
            message="Orders can only be seeded for users with CUSTOMER role.",
            status_code=422,
            details={"user_id": str(customer.id), "role": customer.role.value},
        )
    return customer


def _resolve_seed_promo(
    db: Session,
    spec: SeedOrderSpec,
    promos_by_key: dict[str, Promo],
) -> Promo | None:
    """Locate optional promo for a seeded order by `promo_id`, `promo_code`, or `promo_key`."""
    if spec.promo_key is not None:
        promo = promos_by_key.get(spec.promo_key)
        if promo is None:
            raise AppError(
                code="VALIDATION_ERROR",
                message=f"Unknown promo_key '{spec.promo_key}' in seed request.",
                status_code=422,
                details={"promo_key": spec.promo_key},
            )
        return promo
    if spec.promo_id is not None:
        promo = db.get(Promo, spec.promo_id)
        if promo is None:
            raise AppError(
                code="NOT_FOUND",
                message="Target promo for seeded order was not found.",
                status_code=404,
            )
        return promo
    if spec.promo_code is not None:
        promo = db.scalar(
            select(Promo).where(func.lower(Promo.code) == spec.promo_code.lower())
        )
        if promo is None:
            raise AppError(
                code="NOT_FOUND",
                message="Target promo code for seeded order was not found.",
                status_code=404,
                details={"promo_code": spec.promo_code},
            )
        return promo
    return None


def _resolve_seed_order_items(
    db: Session,
    spec: SeedOrderSpec,
) -> OrderedDict[Product, int]:
    """Resolve and aggregate order items referenced by `product_id` or `sku`."""
    aggregated_by_id: OrderedDict[uuid.UUID, tuple[Product, int]] = OrderedDict()

    for item in spec.items:
        product: Product | None
        if item.product_id is not None:
            product = db.get(Product, item.product_id)
        else:
            assert item.sku is not None
            product = db.scalar(select(Product).where(Product.sku == item.sku))

        if product is None:
            raise AppError(
                code="NOT_FOUND",
                message="Product referenced in seeded order item was not found.",
                status_code=404,
                details={
                    "product_id": str(item.product_id) if item.product_id else None,
                    "sku": item.sku,
                },
            )

        prev_qty = aggregated_by_id[product.id][1] if product.id in aggregated_by_id else 0
        aggregated_by_id[product.id] = (product, prev_qty + item.qty)

    result: OrderedDict[Product, int] = OrderedDict()
    for prod, qty in aggregated_by_id.values():
        result[prod] = qty
    return result


def seed_custom_scenario(db: Session, payload: TestSeedRequest) -> TestSeedResponse:
    """Create custom users, wallet balances, promos, and orders in any state atomically.

    Preserves all PostgreSQL constraints and `GET /test/invariants` (`balance == SUM(ledger)`).
    """
    now = clock.now()
    users_by_key: dict[str, User] = {}
    promos_by_key: dict[str, Promo] = {}

    created_users: list[tuple[str | None, User, Wallet | None]] = []
    created_promos: list[SeededPromoResult] = []
    created_orders: list[SeededOrderResult] = []

    # 1. Users & initial wallet balances
    for user_spec in payload.users:
        if user_spec.key is not None:
            if user_spec.key in users_by_key:
                raise AppError(
                    code="VALIDATION_ERROR",
                    message=f"Duplicate user key '{user_spec.key}' in seed payload.",
                    status_code=422,
                    details={"key": user_spec.key},
                )

        email = (
            user_spec.email
            if user_spec.email is not None
            else f"seed.{uuid.uuid4().hex[:10]}@nusabill.test"
        )
        existing_user = db.scalar(
            select(User.id).where(func.lower(User.email) == email.lower())
        )
        if existing_user is not None:
            raise AppError(
                code="CONFLICT",
                message=f"User email '{email}' already exists.",
                status_code=409,
                details={"email": email},
            )

        pwd_hash = (
            get_baseline_password_hash()
            if user_spec.password == BASELINE_DEFAULT_PASSWORD
            else hash_password(user_spec.password)
        )
        user = User(
            email=email,
            password_hash=pwd_hash,
            full_name=user_spec.full_name,
            role=user_spec.role,
            status=user_spec.status,
            failed_login_count=0,
            locked_until=None,
            created_at=now,
            updated_at=now,
        )
        db.add(user)
        db.flush()

        wallet: Wallet | None = None
        if user.role == UserRole.CUSTOMER:
            wallet = Wallet(
                user_id=user.id,
                balance=0,
                created_at=now,
                updated_at=now,
            )
            db.add(wallet)
            db.flush()
            if user_spec.initial_balance > 0:
                wallet = _fund_wallet_via_seed_topup_in_tx(
                    db,
                    user_id=user.id,
                    amount=user_spec.initial_balance,
                    now=now,
                    description="Test seed initial wallet balance",
                )

        if user_spec.key is not None:
            users_by_key[user_spec.key] = user
        created_users.append((user_spec.key, user, wallet))

    # 2. Promos
    for promo_spec in payload.promos:
        if promo_spec.key is not None and promo_spec.key in promos_by_key:
            raise AppError(
                code="VALIDATION_ERROR",
                message=f"Duplicate promo key '{promo_spec.key}' in seed payload.",
                status_code=422,
                details={"key": promo_spec.key},
            )

        existing_promo = db.scalar(
            select(Promo.id).where(func.lower(Promo.code) == promo_spec.code.lower())
        )
        if existing_promo is not None:
            raise AppError(
                code="CONFLICT",
                message=f"Promo code '{promo_spec.code}' already exists.",
                status_code=409,
                details={"code": promo_spec.code},
            )

        valid_from = (
            promo_spec.valid_from
            if promo_spec.valid_from is not None
            else now - timedelta(days=1)
        )
        valid_to = (
            promo_spec.valid_to
            if promo_spec.valid_to is not None
            else now + timedelta(days=30)
        )
        if valid_to <= valid_from:
            raise AppError(
                code="VALIDATION_ERROR",
                message="Promo valid_to must be strictly later than valid_from.",
                status_code=422,
                details={
                    "valid_from": valid_from.isoformat(),
                    "valid_to": valid_to.isoformat(),
                },
            )

        promo = Promo(
            code=promo_spec.code,
            discount_type=promo_spec.discount_type,
            value=promo_spec.value,
            max_discount=promo_spec.max_discount,
            min_spend=promo_spec.min_spend,
            quota=promo_spec.quota,
            used=promo_spec.used,
            valid_from=valid_from,
            valid_to=valid_to,
            active=promo_spec.active,
            created_at=now,
            updated_at=now,
        )
        db.add(promo)
        db.flush()

        if promo_spec.key is not None:
            promos_by_key[promo_spec.key] = promo
        created_promos.append(
            SeededPromoResult(key=promo_spec.key, id=promo.id, code=promo.code)
        )

    # 3. Orders (with companion PaymentAttempt, WalletLedger, Invoice, and Refund as required)
    for order_spec in payload.orders:
        customer = _resolve_seed_customer(db, order_spec, users_by_key)
        ensure_user_wallet(db, customer.id)
        resolved_items = _resolve_seed_order_items(db, order_spec)
        promo = _resolve_seed_promo(db, order_spec, promos_by_key)

        subtotal = sum(prod.price * qty for prod, qty in resolved_items.items())
        discount = (
            calculate_promo_discount(
                subtotal=subtotal,
                discount_type=promo.discount_type,
                value=promo.value,
                max_discount=promo.max_discount,
            )
            if promo is not None
            else 0
        )
        total = subtotal - discount

        if order_spec.status in REFUND_ORDER_STATUSES and total <= 0:
            raise AppError(
                code="VALIDATION_ERROR",
                message="Cannot seed a refund status for an order with total Rp0.",
                status_code=422,
                details={"status": order_spec.status.value, "total": total},
            )

        expires_at: datetime | None = None
        paid_at: datetime | None = None
        if order_spec.status == OrderStatus.PENDING_PAYMENT:
            expires_at = now + timedelta(minutes=ORDER_EXPIRY_MINUTES)
        elif order_spec.status == OrderStatus.EXPIRED:
            expires_at = now - timedelta(minutes=1)
        elif order_spec.status in PAID_AND_POST_PAID_STATUSES:
            paid_at = now - timedelta(seconds=order_spec.paid_age_seconds)

        created_ts = paid_at if paid_at is not None else now
        order = Order(
            user_id=customer.id,
            created_by=customer.id,
            status=order_spec.status,
            subtotal=subtotal,
            discount=discount,
            total=total,
            promo_id=promo.id if promo is not None else None,
            expires_at=expires_at,
            paid_at=paid_at,
            idempotency_key=None,
            created_at=created_ts,
            updated_at=now,
        )
        db.add(order)
        db.flush()

        for prod, qty in resolved_items.items():
            db.add(
                OrderItem(
                    order_id=order.id,
                    product_id=prod.id,
                    qty=qty,
                    unit_price=prod.price,
                    created_at=created_ts,
                    updated_at=created_ts,
                )
            )
        db.flush()

        invoice: Invoice | None = None
        refund: Refund | None = None

        if order_spec.status in PAID_AND_POST_PAID_STATUSES:
            assert paid_at is not None
            if promo is not None and order_spec.status != OrderStatus.REFUNDED:
                if promo.used + 1 > promo.quota:
                    raise AppError(
                        code="PROMO_QUOTA_EXHAUSTED",
                        message=f"Promo '{promo.code}' quota is insufficient to seed a paid order.",
                        status_code=422,
                        details={
                            "code": promo.code,
                            "quota": promo.quota,
                            "used": promo.used,
                        },
                    )
                promo.used += 1
                promo.updated_at = now

            if total > 0:
                _fund_wallet_via_seed_topup_in_tx(
                    db,
                    user_id=customer.id,
                    amount=total,
                    now=paid_at,
                    description=f"Test seed historical funding for order {order.id}",
                )
                debit_wallet_in_tx(
                    db,
                    user_id=customer.id,
                    amount=total,
                    ledger_type=LedgerType.PURCHASE,
                    ref_type=LedgerRefType.ORDER,
                    ref_id=order.id,
                    description=f"Test seed payment for order {order.id}",
                    now=paid_at,
                )
                db.add(
                    PaymentAttempt(
                        purpose=PaymentPurpose.ORDER,
                        order_id=order.id,
                        user_id=customer.id,
                        method_type=PaymentMethodType.WALLET,
                        channel="WALLET",
                        provider=PaymentProvider.FAKE,
                        provider_ref=f"SEED-PAY-{uuid.uuid4().hex[:12].upper()}",
                        amount=total,
                        fee=0,
                        paid_amount=total,
                        status=PaymentAttemptStatus.PAID,
                        expires_at=None,
                        paid_at=paid_at,
                        idempotency_key=f"seed-pay-{order.id}",
                        request_payload={
                            "order_id": str(order.id),
                            "method": "WALLET",
                            "note": None,
                        },
                        response_payload={
                            "gateway_mode": "success",
                            "paid_amount": total,
                            "seed": True,
                        },
                        created_at=paid_at,
                        updated_at=paid_at,
                    )
                )
                db.flush()

            invoice = ensure_invoice_for_paid_order_in_tx(
                db,
                order=order,
                issued_at=paid_at,
            )

        if order_spec.status in REFUND_ORDER_STATUSES:
            if order_spec.status == OrderStatus.REFUND_REQUESTED:
                ref_status = RefundStatus.REQUESTED
                decided_by = None
                decided_at = None
                decision_reason = None
            elif order_spec.status == OrderStatus.REFUNDED:
                ref_status = RefundStatus.APPROVED
                reviewer = _resolve_or_create_staff_reviewer_in_tx(
                    db,
                    exclude_user_id=customer.id,
                    now=now,
                )
                decided_by = reviewer.id
                decided_at = now
                decision_reason = order_spec.decision_reason
            else:
                ref_status = RefundStatus.REJECTED
                reviewer = _resolve_or_create_staff_reviewer_in_tx(
                    db,
                    exclude_user_id=customer.id,
                    now=now,
                )
                decided_by = reviewer.id
                decided_at = now
                decision_reason = (
                    order_spec.decision_reason.strip()
                    if order_spec.decision_reason and order_spec.decision_reason.strip()
                    else "Seeded refund rejected"
                )

            refund = Refund(
                order_id=order.id,
                requested_by=customer.id,
                amount=total,
                reason=order_spec.refund_reason.strip(),
                decision_reason=decision_reason,
                status=ref_status,
                refund_destination=RefundDestination.WALLET,
                decided_by=decided_by,
                decided_at=decided_at,
                created_at=now,
                updated_at=now,
            )
            db.add(refund)
            db.flush()

            if ref_status == RefundStatus.APPROVED:
                credit_wallet_in_tx(
                    db,
                    user_id=customer.id,
                    amount=total,
                    ledger_type=LedgerType.REFUND,
                    ref_type=LedgerRefType.REFUND,
                    ref_id=refund.id,
                    description=f"Test seed approved refund for order {order.id}",
                    now=now,
                )

        created_orders.append(
            SeededOrderResult(
                id=order.id,
                user_id=customer.id,
                status=order.status,
                subtotal=order.subtotal,
                discount=order.discount,
                total=order.total,
                invoice_id=invoice.id if invoice is not None else None,
                invoice_number=invoice.number if invoice is not None else None,
                refund_id=refund.id if refund is not None else None,
            )
        )

    db.commit()

    user_results: list[SeededUserResult] = []
    for key, user, wallet in created_users:
        if wallet is not None:
            db.refresh(wallet)
        user_results.append(
            SeededUserResult(
                key=key,
                id=user.id,
                email=user.email,
                role=user.role,
                status=user.status,
                wallet_id=wallet.id if wallet is not None else None,
                wallet_balance=wallet.balance if wallet is not None else None,
            )
        )

    return TestSeedResponse(
        users=user_results,
        promos=created_promos,
        orders=created_orders,
    )
