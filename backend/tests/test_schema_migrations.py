"""Phase 1 database schema, migration round-trip, and PostgreSQL constraint tests."""

from collections.abc import Generator
from datetime import datetime, timedelta, timezone
from pathlib import Path
import uuid

from alembic import command
from alembic.config import Config
import pytest
from sqlalchemy import inspect, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Session

from app.core.database import SessionLocal, engine
from app.models import (
    AuditLog,
    DiscountType,
    FeeType,
    LedgerRefType,
    LedgerType,
    Order,
    OrderStatus,
    PaymentAttempt,
    PaymentAttemptStatus,
    PaymentEvent,
    PaymentMethodConfig,
    PaymentMethodType,
    PaymentProvider,
    PaymentPurpose,
    Promo,
    Refund,
    RefundDestination,
    RefundStatus,
    User,
    UserRole,
    UserStatus,
    Wallet,
    WalletLedger,
)

EXPECTED_TABLES = {
    "users",
    "refresh_tokens",
    "wallets",
    "wallet_ledger",
    "products",
    "promos",
    "orders",
    "order_items",
    "payment_method_config",
    "payment_attempts",
    "payment_events",
    "invoices",
    "refunds",
    "audit_logs",
}


def _alembic_config() -> Config:
    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    return cfg


@pytest.fixture(scope="module", autouse=True)
def migrated_database() -> Generator[None, None, None]:
    """Verify full Alembic downgrade -> upgrade cycle before constraint tests."""
    cfg = _alembic_config()
    engine.dispose()
    command.downgrade(cfg, "base")

    inspector_empty = inspect(engine)
    remaining = set(inspector_empty.get_table_names()) - {"alembic_version"}
    assert remaining == set(), f"Downgrade left tables behind: {remaining}"

    command.upgrade(cfg, "head")
    yield


@pytest.fixture
def db_session() -> Generator[Session, None, None]:
    """Provide an isolated database session that rolls back rows per test."""
    session = SessionLocal()
    try:
        yield session
    finally:
        session.rollback()
        session.close()


def test_all_14_tables_and_revised_columns_exist() -> None:
    """Schema creates 14 tables, omits orders.fee, and includes paid_amount & events.amount."""
    inspector = inspect(engine)
    actual_tables = set(inspector.get_table_names()) - {"alembic_version"}
    assert actual_tables == EXPECTED_TABLES

    order_cols = {c["name"] for c in inspector.get_columns("orders")}
    assert "fee" not in order_cols

    attempt_cols = {c["name"] for c in inspector.get_columns("payment_attempts")}
    assert {"amount", "fee", "paid_amount"}.issubset(attempt_cols)

    event_cols = {c["name"] for c in inspector.get_columns("payment_events")}
    assert "amount" in event_cols

    assert set(LedgerRefType) == {
        LedgerRefType.PAYMENT_ATTEMPT,
        LedgerRefType.ORDER,
        LedgerRefType.REFUND,
    }


def test_user_email_is_case_insensitive_unique(db_session: Session) -> None:
    """Functional index uq_users_email_lower rejects case-variant duplicate emails."""
    suffix = uuid.uuid4().hex[:8]
    u1 = User(
        email=f"QA.{suffix}@NusaBill.test",
        password_hash="argon2$hash",
        full_name="QA One",
        role=UserRole.CUSTOMER,
        status=UserStatus.ACTIVE,
    )
    u2 = User(
        email=f"qa.{suffix}@nusabill.test",
        password_hash="argon2$hash",
        full_name="QA Duplicate",
        role=UserRole.CUSTOMER,
        status=UserStatus.ACTIVE,
    )
    db_session.add(u1)
    db_session.flush()

    db_session.add(u2)
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()


def test_wallet_negative_balance_and_ledger_immutability(db_session: Session) -> None:
    """BR-01 & BR-09: Wallet rejects negative balance and wallet_ledger rejects UPDATE/DELETE."""
    user = User(
        email=f"wallet.{uuid.uuid4().hex[:8]}@nusabill.test",
        password_hash="argon2$hash",
        full_name="Wallet User",
        role=UserRole.CUSTOMER,
        status=UserStatus.ACTIVE,
    )
    db_session.add(user)
    db_session.flush()

    db_session.add(Wallet(user_id=user.id, balance=-1))
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()

    user = User(
        email=f"ledger.{uuid.uuid4().hex[:8]}@nusabill.test",
        password_hash="argon2$hash",
        full_name="Ledger User",
        role=UserRole.CUSTOMER,
        status=UserStatus.ACTIVE,
    )
    db_session.add(user)
    db_session.flush()

    wallet = Wallet(user_id=user.id, balance=50_000)
    db_session.add(wallet)
    db_session.flush()

    entry = WalletLedger(
        wallet_id=wallet.id,
        type=LedgerType.ADJUSTMENT,
        amount=50_000,
        ref_type=LedgerRefType.PAYMENT_ATTEMPT,
        ref_id=uuid.uuid4(),
        description="Overpayment adjustment credit",
    )
    db_session.add(entry)
    db_session.flush()

    with pytest.raises(DBAPIError):
        db_session.execute(
            text("UPDATE wallet_ledger SET amount = 99999 WHERE id = :id"),
            {"id": entry.id},
        )
    db_session.rollback()


def test_audit_logs_and_payment_events_append_only(db_session: Session) -> None:
    """BR-10, BR-13 & ADR-003: audit_logs blocks mutations; payment_events locks amount & payload."""
    log = AuditLog(
        actor_id=None,
        action="SYSTEM_BOOT",
        entity_type="SYSTEM",
        entity_id="init",
        before_payload=None,
        after_payload={"ok": True},
    )
    db_session.add(log)
    db_session.flush()

    with pytest.raises(DBAPIError):
        db_session.execute(
            text("DELETE FROM audit_logs WHERE id = :id"),
            {"id": log.id},
        )
    db_session.rollback()

    ev = PaymentEvent(
        attempt_id=None,
        provider=PaymentProvider.FAKE,
        provider_event_id=f"evt-{uuid.uuid4().hex}",
        event_type="payment.paid",
        amount=54_000,
        raw_payload={"amount": 54_000},
        signature_valid=True,
    )
    db_session.add(ev)
    db_session.flush()

    # ADR-003: processed_at and processing_result ARE allowed to be updated
    db_session.execute(
        text(
            "UPDATE payment_events "
            "SET processed_at = now(), processing_result = 'PROCESSED_OK' "
            "WHERE id = :id"
        ),
        {"id": ev.id},
    )

    # Tampering with immutable `amount` column must be rejected by trigger
    with pytest.raises(DBAPIError):
        db_session.execute(
            text("UPDATE payment_events SET amount = 1000 WHERE id = :id"),
            {"id": ev.id},
        )
    db_session.rollback()


def test_order_total_formula_bps_and_attempt_amount_gt_fee(db_session: Session) -> None:
    """ADR-002 & ADR-004: orders.total = subtotal - discount, bps 0..10000, attempt amount > fee."""
    user = User(
        email=f"ord.{uuid.uuid4().hex[:8]}@nusabill.test",
        password_hash="argon2$hash",
        full_name="Order User",
        role=UserRole.CUSTOMER,
        status=UserStatus.ACTIVE,
    )
    db_session.add(user)
    db_session.flush()

    # Mismatched total (e.g. trying to sneak a fee into orders.total) must fail
    bad_order = Order(
        user_id=user.id,
        created_by=user.id,
        status=OrderStatus.PENDING_PAYMENT,
        subtotal=50_000,
        discount=5_000,
        total=49_000,  # should be 45_000
    )
    db_session.add(bad_order)
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()

    # PaymentMethodConfig PERCENT > 10000 bps fails
    db_session.add(
        PaymentMethodConfig(
            method_type=PaymentMethodType.QRIS,
            channel=f"QRIS_{uuid.uuid4().hex[:6]}",
            active=True,
            min_amount=10_000,
            max_amount=10_000_000,
            expires_in_seconds=900,
            fee_type=FeeType.PERCENT,
            fee_value=10_001,
        )
    )
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()

    # Promo PERCENT > 10000 bps fails
    now = datetime.now(timezone.utc)
    db_session.add(
        Promo(
            code=f"BADBPS{uuid.uuid4().hex[:6]}",
            discount_type=DiscountType.PERCENT,
            value=10_001,
            max_discount=None,
            min_spend=0,
            quota=10,
            used=0,
            valid_from=now,
            valid_to=now + timedelta(days=7),
            active=True,
        )
    )
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()

    # PaymentAttempt with amount <= fee fails ck_payment_attempts_amount_gt_fee
    user2 = User(
        email=f"pay.{uuid.uuid4().hex[:8]}@nusabill.test",
        password_hash="argon2$hash",
        full_name="Pay User",
        role=UserRole.CUSTOMER,
        status=UserStatus.ACTIVE,
    )
    db_session.add(user2)
    db_session.flush()

    db_session.add(
        PaymentAttempt(
            purpose=PaymentPurpose.TOPUP,
            order_id=None,
            user_id=user2.id,
            method_type=PaymentMethodType.VA,
            channel="BCA_VA",
            provider=PaymentProvider.FAKE,
            amount=4_000,
            fee=4_000,  # net principal = 0 -> invalid
            paid_amount=None,
            status=PaymentAttemptStatus.PENDING,
            idempotency_key=f"idem-{uuid.uuid4().hex}",
            request_payload={},
            response_payload={},
        )
    )
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()


def test_refund_full_unique_finality_and_decision_constraints(db_session: Session) -> None:
    """BR-05, BR-23 & ADR-004: Full unique refunds.order_id (even after REJECTED), 4-eyes, reason."""
    customer = User(
        email=f"cust.{uuid.uuid4().hex[:8]}@nusabill.test",
        password_hash="argon2$hash",
        full_name="Customer",
        role=UserRole.CUSTOMER,
        status=UserStatus.ACTIVE,
    )
    cs_requester = User(
        email=f"cs1.{uuid.uuid4().hex[:8]}@nusabill.test",
        password_hash="argon2$hash",
        full_name="CS Requester",
        role=UserRole.CS,
        status=UserStatus.ACTIVE,
    )
    cs_decider = User(
        email=f"cs2.{uuid.uuid4().hex[:8]}@nusabill.test",
        password_hash="argon2$hash",
        full_name="CS Decider",
        role=UserRole.CS,
        status=UserStatus.ACTIVE,
    )
    db_session.add_all([customer, cs_requester, cs_decider])
    db_session.flush()

    order = Order(
        user_id=customer.id,
        created_by=customer.id,
        status=OrderStatus.REFUND_REJECTED,
        subtotal=50_000,
        discount=0,
        total=50_000,
    )
    db_session.add(order)
    db_session.flush()

    rejected_refund = Refund(
        order_id=order.id,
        requested_by=cs_requester.id,
        decided_by=cs_decider.id,
        decided_at=datetime.now(timezone.utc),
        amount=50_000,
        reason="Wrong number",
        decision_reason="Already consumed",
        status=RefundStatus.REJECTED,
        refund_destination=RefundDestination.WALLET,
    )
    db_session.add(rejected_refund)
    db_session.flush()

    # Even after REJECTED, a second refund row for the same order is prohibited (uq_refunds_order_id)
    second_refund = Refund(
        order_id=order.id,
        requested_by=customer.id,
        amount=50_000,
        reason="Try again",
        status=RefundStatus.REQUESTED,
        refund_destination=RefundDestination.WALLET,
    )
    db_session.add(second_refund)
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()

    # REJECTED without decision_reason must fail ck_refunds_rejection_reason_required
    cust2 = User(
        email=f"c2.{uuid.uuid4().hex[:8]}@nusabill.test",
        password_hash="argon2$hash",
        full_name="Cust 2",
        role=UserRole.CUSTOMER,
        status=UserStatus.ACTIVE,
    )
    admin = User(
        email=f"adm.{uuid.uuid4().hex[:8]}@nusabill.test",
        password_hash="argon2$hash",
        full_name="Admin",
        role=UserRole.ADMIN,
        status=UserStatus.ACTIVE,
    )
    db_session.add_all([cust2, admin])
    db_session.flush()

    ord2 = Order(
        user_id=cust2.id,
        created_by=cust2.id,
        status=OrderStatus.REFUND_REJECTED,
        subtotal=30_000,
        discount=0,
        total=30_000,
    )
    db_session.add(ord2)
    db_session.flush()

    db_session.add(
        Refund(
            order_id=ord2.id,
            requested_by=cust2.id,
            decided_by=admin.id,
            decided_at=datetime.now(timezone.utc),
            amount=30_000,
            reason="Cancel",
            decision_reason=None,  # violates ck_refunds_rejection_reason_required
            status=RefundStatus.REJECTED,
            refund_destination=RefundDestination.WALLET,
        )
    )
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()
