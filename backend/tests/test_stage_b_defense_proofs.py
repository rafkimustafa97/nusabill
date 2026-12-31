"""Stage B (Fase B4-1) Defense-in-Depth, DB Trigger Immutability, & 10x10 State Machine Proofs.

Covers the Unit/DB-level test cases from `docs/TEST_CASES.md`:
- `TC-SYS-002`: `GET /health` returns `503 SERVICE_UNAVAILABLE` envelope + `X-Request-Id` on DB outage.
- `TC-SYS-007`: Unhandled exception fallback returns `500 INTERNAL_ERROR` without traceback leakage.
- `TC-SYS-008` & `TC-SYS-009`: `trg_wallet_ledger_immutable` blocks SQL `UPDATE` and `DELETE`.
- `TC-SYS-010`: `trg_audit_logs_immutable` blocks SQL `UPDATE` and `DELETE`.
- `TC-SYS-011` & `TC-SYS-012`: `trg_payment_events_append_only` blocks `DELETE` & forensic-column mutation,
  while selectively allowing `processed_at` and `processing_result` updates (`IMP-12`, `ADR-003`).
- `TC-WLT-031`: `ck_wallets_balance_non_negative` rejects negative balance at PostgreSQL level.
- `TC-PRM-037`: `ck_promos_used_within_quota` rejects `used > quota` and `used < 0`.
- `TC-RFD-028`: `ck_refunds_decider_not_requester` (`BR-23`) & `ck_refunds_rejection_reason_required`.
- `TC-ORD-041`: Exhaustive `10 x 10` (`100`-cell) parameterized `OrderStatus` transition proof (`Q10-D`).
- `TC-RBAC-016` & `TC-META-004`: `APP_ENV in {"production", "demo"}` forces all `/test/*` to `404`
  even with valid `X-Test-Secret` and forces all 8 `BugFlag` evaluations to `False` even when `BUG_*=true`.
"""

from __future__ import annotations

from collections.abc import Generator
from datetime import datetime, timedelta, timezone
import uuid

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.core.bug_flags import BugFlag, bug_flags, is_bug_enabled
from app.core.config import DEFAULT_TEST_SECRET, get_settings
from app.core.database import SessionLocal, get_db
from app.core.errors import AppError
from app.main import create_app
from app.models import (
    AuditLog,
    DiscountType,
    LedgerRefType,
    LedgerType,
    Order,
    OrderStatus,
    PaymentEvent,
    PaymentProvider,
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
from app.services.order_state import (
    ORDER_TRANSITIONS,
    TransitionActor,
    validate_order_transition,
)


@pytest.fixture
def isolated_db() -> Generator[Session, None, None]:
    """Provide a database session that always rolls back uncommitted test rows."""
    session = SessionLocal()
    try:
        yield session
    finally:
        session.rollback()
        session.close()


def _make_user(
    session: Session,
    *,
    role: UserRole = UserRole.CUSTOMER,
) -> User:
    user = User(
        email=f"stageb.{uuid.uuid4().hex[:10]}@nusabill.test",
        password_hash="argon2id$test-placeholder-hash",
        full_name="Stage B Defense User",
        role=role,
        status=UserStatus.ACTIVE,
    )
    session.add(user)
    session.flush()
    return user


# ---------------------------------------------------------------------------
# TC-SYS-002 & TC-SYS-007 (503 DB Outage & 500 Unhandled Fallback Contract)
# ---------------------------------------------------------------------------


def test_tc_sys_002_health_returns_503_envelope_when_database_fails() -> None:
    """TC-SYS-002: Simulated DB failure on GET /health yields 503 SERVICE_UNAVAILABLE + X-Request-Id."""
    app = create_app()

    class BrokenSession:
        def execute(self, *_args: object, **_kwargs: object) -> None:
            raise OperationalError("SELECT 1", {}, Exception("connection refused"))

    def _broken_get_db() -> Generator[object, None, None]:
        yield BrokenSession()

    app.dependency_overrides[get_db] = _broken_get_db
    with TestClient(app) as test_client:
        res = test_client.get("/health", headers={"X-Request-Id": "health-db-down-01"})

    assert res.status_code == 503
    assert res.headers.get("X-Request-Id") == "health-db-down-01"
    body = res.json()
    assert sorted(body.keys()) == ["code", "details", "message"]
    assert body["code"] == "SERVICE_UNAVAILABLE"
    assert body["details"] == {"database": "unreachable"}


def test_tc_sys_007_unhandled_exception_returns_500_internal_error_without_traceback() -> None:
    """TC-SYS-007: Unexpected runtime error returns clean 500 INTERNAL_ERROR envelope."""
    app = create_app()

    @app.get("/_stage_b_boom")
    def _boom() -> dict[str, str]:
        raise RuntimeError("secret internal failure detail")

    with TestClient(app, raise_server_exceptions=False) as test_client:
        res = test_client.get("/_stage_b_boom", headers={"X-Request-Id": "boom-500-check"})

    assert res.status_code == 500
    assert res.headers.get("X-Request-Id") == "boom-500-check"
    body = res.json()
    assert sorted(body.keys()) == ["code", "details", "message"]
    assert body["code"] == "INTERNAL_ERROR"
    assert "secret internal failure detail" not in body["message"]
    assert "Traceback" not in body["message"]


def test_lsn_010_regression_nul_byte_in_json_and_query_returns_422_not_500() -> None:
    """LSN-010 Regression (TC-SYS-014): NUL (0x00) characters in JSON or query params must return 422, never 500."""
    with TestClient(create_app(), raise_server_exceptions=False) as client:
        # 1. NUL character inside JSON string body on POST /auth/login (exact crash found by Schemathesis)
        res_json = client.post(
            "/auth/login",
            json={"email": "nul\x00user@nusabill.test", "password": "Password123"},
            headers={"X-Request-Id": "lsn-010-json-nul"},
        )
        assert res_json.status_code == 422, f"Expected 422, got {res_json.status_code}: {res_json.text}"
        assert res_json.headers.get("X-Request-Id") == "lsn-010-json-nul"
        body_json = res_json.json()
        assert sorted(body_json.keys()) == ["code", "details", "message"]
        assert body_json["code"] == "VALIDATION_ERROR"

        # 2. URL-encoded NUL byte (%00) in query parameter on GET /products?q=%00
        res_query = client.get(
            "/products?q=paket%00data",
            headers={"X-Request-Id": "lsn-010-query-nul"},
        )
        assert res_query.status_code == 422, f"Expected 422, got {res_query.status_code}: {res_query.text}"
        assert res_query.headers.get("X-Request-Id") == "lsn-010-query-nul"
        assert res_query.json()["code"] == "VALIDATION_ERROR"


# ---------------------------------------------------------------------------
# TC-SYS-008..012 (PostgreSQL Append-Only Triggers: ERRCODE 55000 & IMP-12)
# ---------------------------------------------------------------------------


def test_tc_sys_008_and_009_wallet_ledger_trigger_blocks_update_and_delete(
    isolated_db: Session,
) -> None:
    """TC-SYS-008 & TC-SYS-009: trg_wallet_ledger_immutable rejects UPDATE and DELETE."""
    user = _make_user(isolated_db)
    wallet = Wallet(user_id=user.id, balance=50_000)
    isolated_db.add(wallet)
    isolated_db.flush()

    entry = WalletLedger(
        wallet_id=wallet.id,
        type=LedgerType.TOPUP,
        amount=50_000,
        ref_type=LedgerRefType.PAYMENT_ATTEMPT,
        ref_id=uuid.uuid4(),
        description="Immutable ledger test",
    )
    isolated_db.add(entry)
    isolated_db.flush()

    sp_upd = isolated_db.begin_nested()
    with pytest.raises(DBAPIError) as upd_exc:
        isolated_db.execute(
            text("UPDATE wallet_ledger SET amount = 999999 WHERE id = :id"),
            {"id": entry.id},
        )
    sp_upd.rollback()
    assert "55000" in str(upd_exc.value.orig) or "append-only" in str(upd_exc.value).lower()

    sp_del = isolated_db.begin_nested()
    with pytest.raises(DBAPIError) as del_exc:
        isolated_db.execute(
            text("DELETE FROM wallet_ledger WHERE id = :id"),
            {"id": entry.id},
        )
    sp_del.rollback()
    assert "55000" in str(del_exc.value.orig) or "append-only" in str(del_exc.value).lower()


def test_tc_sys_010_audit_logs_trigger_blocks_update_and_delete(
    isolated_db: Session,
) -> None:
    """TC-SYS-010: trg_audit_logs_immutable rejects UPDATE and DELETE."""
    admin = _make_user(isolated_db, role=UserRole.ADMIN)
    log = AuditLog(
        actor_id=admin.id,
        action="ADMIN_LOGIN",
        entity_type="USER",
        entity_id=str(admin.id),
        before_payload=None,
        after_payload={"ok": True},
    )
    isolated_db.add(log)
    isolated_db.flush()

    sp_upd = isolated_db.begin_nested()
    with pytest.raises(DBAPIError):
        isolated_db.execute(
            text("UPDATE audit_logs SET action = 'TAMPERED' WHERE id = :id"),
            {"id": log.id},
        )
    sp_upd.rollback()

    sp_del = isolated_db.begin_nested()
    with pytest.raises(DBAPIError):
        isolated_db.execute(
            text("DELETE FROM audit_logs WHERE id = :id"),
            {"id": log.id},
        )
    sp_del.rollback()


def test_tc_sys_011_and_012_payment_events_trigger_protects_forensics_but_allows_processing_fields(
    isolated_db: Session,
) -> None:
    """TC-SYS-011 & TC-SYS-012: trg_payment_events_append_only enforces IMP-12."""
    evt = PaymentEvent(
        attempt_id=None,
        provider=PaymentProvider.FAKE,
        provider_event_id=f"evt-forensic-{uuid.uuid4().hex[:10]}",
        event_type="payment.callback",
        amount=25_000,
        raw_payload={"status": "PAID"},
        signature_valid=False,
        processing_result="REJECTED_INVALID_SIGNATURE",
    )
    isolated_db.add(evt)
    isolated_db.flush()

    # TC-SYS-011a: DELETE rejected
    sp_del = isolated_db.begin_nested()
    with pytest.raises(DBAPIError):
        isolated_db.execute(
            text("DELETE FROM payment_events WHERE id = :id"),
            {"id": evt.id},
        )
    sp_del.rollback()

    # TC-SYS-011b: Mutating forensic column `signature_valid` or `raw_payload` rejected
    sp_tamper = isolated_db.begin_nested()
    with pytest.raises(DBAPIError):
        isolated_db.execute(
            text("UPDATE payment_events SET signature_valid = true WHERE id = :id"),
            {"id": evt.id},
        )
    sp_tamper.rollback()

    # TC-SYS-012: Updating ONLY `processed_at` and `processing_result` succeeds (ADR-003)
    res = isolated_db.execute(
        text(
            "UPDATE payment_events "
            "SET processed_at = :now, processing_result = 'REVIEWED_FORENSIC' "
            "WHERE id = :id"
        ),
        {"now": datetime.now(timezone.utc), "id": evt.id},
    )
    assert res.rowcount == 1


# ---------------------------------------------------------------------------
# TC-WLT-031, TC-PRM-037, TC-RFD-028 (PostgreSQL CheckConstraints)
# ---------------------------------------------------------------------------


def test_tc_wlt_031_ck_wallets_balance_non_negative(isolated_db: Session) -> None:
    """TC-WLT-031: ck_wallets_balance_non_negative blocks balance < 0 in PostgreSQL."""
    user = _make_user(isolated_db)
    wallet = Wallet(user_id=user.id, balance=0)
    isolated_db.add(wallet)
    isolated_db.flush()

    sp = isolated_db.begin_nested()
    with pytest.raises(IntegrityError):
        isolated_db.execute(
            text("UPDATE wallets SET balance = -1 WHERE id = :id"),
            {"id": wallet.id},
        )
    sp.rollback()


def test_tc_prm_037_ck_promos_used_within_quota(isolated_db: Session) -> None:
    """TC-PRM-037: ck_promos_used_within_quota blocks used > quota and used < 0."""
    now = datetime.now(timezone.utc)
    promo = Promo(
        code=f"CKPRM_{uuid.uuid4().hex[:8].upper()}",
        discount_type=DiscountType.FIXED,
        value=5_000,
        min_spend=0,
        quota=2,
        used=0,
        valid_from=now - timedelta(days=1),
        valid_to=now + timedelta(days=1),
        active=True,
    )
    isolated_db.add(promo)
    isolated_db.flush()

    sp_over = isolated_db.begin_nested()
    with pytest.raises(IntegrityError):
        isolated_db.execute(
            text("UPDATE promos SET used = 3 WHERE id = :id"),
            {"id": promo.id},
        )
    sp_over.rollback()

    sp_neg = isolated_db.begin_nested()
    with pytest.raises(IntegrityError):
        isolated_db.execute(
            text("UPDATE promos SET used = -1 WHERE id = :id"),
            {"id": promo.id},
        )
    sp_neg.rollback()


def test_tc_rfd_028_ck_refunds_sod_and_rejection_reason_constraints(
    isolated_db: Session,
) -> None:
    """TC-RFD-028: DB constraints enforce decided_by != requested_by and mandatory decision_reason on REJECTED."""
    cust = _make_user(isolated_db, role=UserRole.CUSTOMER)
    cs1 = _make_user(isolated_db, role=UserRole.CS)
    cs2 = _make_user(isolated_db, role=UserRole.CS)

    order = Order(
        user_id=cust.id,
        created_by=cust.id,
        status=OrderStatus.REFUND_REQUESTED,
        subtotal=50_000,
        discount=0,
        total=50_000,
        paid_at=datetime.now(timezone.utc),
    )
    isolated_db.add(order)
    isolated_db.flush()

    refund = Refund(
        order_id=order.id,
        requested_by=cs1.id,
        amount=50_000,
        reason="Customer asked CS1 for refund",
        status=RefundStatus.REQUESTED,
        refund_destination=RefundDestination.WALLET,
    )
    isolated_db.add(refund)
    isolated_db.flush()

    # 1. Self-decision violates ck_refunds_decider_not_requester (BR-23)
    sp_sod = isolated_db.begin_nested()
    with pytest.raises(IntegrityError):
        isolated_db.execute(
            text(
                "UPDATE refunds SET status = 'APPROVED', decided_by = :same_actor, "
                "decided_at = :now WHERE id = :id"
            ),
            {"same_actor": cs1.id, "now": datetime.now(timezone.utc), "id": refund.id},
        )
    sp_sod.rollback()

    # 2. REJECTED without decision_reason violates ck_refunds_rejection_reason_required
    sp_reason = isolated_db.begin_nested()
    with pytest.raises(IntegrityError):
        isolated_db.execute(
            text(
                "UPDATE refunds SET status = 'REJECTED', decided_by = :cs2, "
                "decided_at = :now, decision_reason = NULL WHERE id = :id"
            ),
            {"cs2": cs2.id, "now": datetime.now(timezone.utc), "id": refund.id},
        )
    sp_reason.rollback()


# ---------------------------------------------------------------------------
# TC-ORD-041 (Exhaustive 10 x 10 = 100-Cell OrderStatus Matrix Proof, Q10-D)
# ---------------------------------------------------------------------------

ALL_STATUS_PAIRS = [
    (from_st, to_st) for from_st in OrderStatus for to_st in OrderStatus
]


@pytest.mark.parametrize(("from_status", "to_status"), ALL_STATUS_PAIRS)
def test_tc_ord_041_exhaustive_10x10_order_transition_matrix(
    from_status: OrderStatus,
    to_status: OrderStatus,
) -> None:
    """TC-ORD-041: Verify all 100 (from_status, to_status) pairs match ORDER_TRANSITIONS (11 valid, 89 invalid)."""
    assert len(ORDER_TRANSITIONS) == 11
    expected_rule = ORDER_TRANSITIONS.get((from_status, to_status))

    if expected_rule is None:
        for actor in TransitionActor:
            with pytest.raises(AppError) as exc_info:
                validate_order_transition(from_status, to_status, actor)
            assert exc_info.value.status_code == 409
            assert exc_info.value.code == "INVALID_STATE_TRANSITION"
    else:
        for actor in TransitionActor:
            if actor in expected_rule.allowed_actors:
                rule = validate_order_transition(from_status, to_status, actor)
                assert rule.from_status == from_status
                assert rule.to_status == to_status
            else:
                with pytest.raises(AppError) as exc_info:
                    validate_order_transition(from_status, to_status, actor)
                assert exc_info.value.status_code == 403
                assert exc_info.value.code == "FORBIDDEN"


# ---------------------------------------------------------------------------
# TC-RBAC-016 & TC-META-004 (Hard-Off Guard for APP_ENV in {"production", "demo"})
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("locked_env", ["production", "demo"])
def test_tc_rbac_016_and_meta_004_non_test_envs_block_all_test_hooks_and_force_bugs_false(
    monkeypatch: pytest.MonkeyPatch,
    locked_env: str,
) -> None:
    """TC-RBAC-016 & TC-META-004: In production & demo, /test/* returns 404 and all BUG_* evaluate False."""
    strong_test_secret = "stage-b-strong-non-default-test-secret"
    monkeypatch.setenv("APP_ENV", locked_env)
    monkeypatch.setenv("JWT_SECRET", "stage-b-prod-jwt-secret-at-least-32-characters!")
    monkeypatch.setenv("WEBHOOK_SECRET", "stage-b-prod-webhook-secret-value!")
    monkeypatch.setenv("TEST_SECRET", strong_test_secret)
    monkeypatch.setenv("CORS_ORIGINS", "https://nusabill.example.com")

    for flag in BugFlag:
        monkeypatch.setenv(flag.value, "true")

    get_settings.cache_clear()
    try:
        # Even when all BUG_* env vars are "true" and runtime overrides are set, every flag must be False
        bug_flags.update_overrides({flag: True for flag in BugFlag})
        for flag in BugFlag:
            assert is_bug_enabled(flag) is False, (
                f"{flag.value} must be forced False when APP_ENV={locked_env}"
            )

        app = create_app()
        headers = {"X-Test-Secret": strong_test_secret}
        test_endpoints = [
            ("POST", "/test/reset"),
            ("POST", "/test/seed"),
            ("POST", "/test/clock"),
            ("POST", "/test/run-expiry"),
            ("POST", "/test/payment-mode"),
            ("GET", "/test/invariants"),
            ("GET", "/test/bugs"),
            ("POST", "/test/bugs"),
        ]

        with TestClient(app) as test_client:
            for method, path in test_endpoints:
                res = test_client.request(method, path, headers=headers, json={})
                assert res.status_code == 404, (
                    f"{method} {path} returned {res.status_code} instead of 404 in APP_ENV={locked_env}"
                )
                assert res.json()["code"] == "NOT_FOUND"
    finally:
        bug_flags.reset_runtime_overrides()
        get_settings.cache_clear()


# ---------------------------------------------------------------------------
# LSN-012 Regression: Concurrent POST /orders with identical Idempotency-Key
# ---------------------------------------------------------------------------


def test_lsn_012_regression_parallel_create_order_same_idempotency_key_serializes_without_integrity_error() -> None:
    """LSN-012 / TC-ORD-014: 4 concurrent create_order calls with same Idempotency-Key must all return the same order without IntegrityError."""
    from concurrent.futures import ThreadPoolExecutor
    import threading

    from sqlalchemy import delete, select

    from app.models.catalog import Product
    from app.models.order import OrderItem
    from app.schemas.order import OrderCreateRequest, OrderItemInput
    from app.services.order_service import create_order

    setup_db = SessionLocal()
    cust = _make_user(setup_db, role=UserRole.CUSTOMER)
    product = setup_db.scalar(select(Product).where(Product.active.is_(True)).limit(1))
    assert product is not None
    product_id = product.id
    cust_id = cust.id
    setup_db.commit()
    setup_db.close()

    same_key = f"lsn012-race-{uuid.uuid4().hex[:12]}"
    barrier = threading.Barrier(4)

    def _worker() -> uuid.UUID:
        worker_db = SessionLocal()
        try:
            actor = worker_db.get(User, cust_id)
            assert actor is not None
            payload = OrderCreateRequest(
                items=[OrderItemInput(product_id=product_id, qty=1)],
                as_draft=False,
            )
            barrier.wait(timeout=5.0)
            res = create_order(worker_db, actor, payload, idempotency_key=same_key)
            return res.id
        finally:
            worker_db.close()

    try:
        with ThreadPoolExecutor(max_workers=4) as pool:
            order_ids = list(pool.map(lambda _: _worker(), range(4)))

        assert len(set(order_ids)) == 1
    finally:
        cleanup_db = SessionLocal()
        try:
            created_orders = list(
                cleanup_db.scalars(select(Order.id).where(Order.user_id == cust_id)).all()
            )
            if created_orders:
                cleanup_db.execute(
                    delete(OrderItem).where(OrderItem.order_id.in_(created_orders))
                )
                cleanup_db.execute(delete(Order).where(Order.id.in_(created_orders)))
            cleanup_db.execute(delete(User).where(User.id == cust_id))
            cleanup_db.commit()
        finally:
            cleanup_db.close()


# ---------------------------------------------------------------------------
# TC-PAY-014 & TC-PAY-015 DB-Level Forensic & provider_ref Lookup Proof
# ---------------------------------------------------------------------------


def test_tc_pay_014_and_015_db_provider_ref_lookup_and_invalid_signature_forensic_row() -> None:
    """TC-PAY-014 & TC-PAY-015: Prove callback lookup via DB `provider_ref` (without attempt_id) and DB persistence of `signature_valid=False`."""
    import json

    from sqlalchemy import delete, select

    from app.core.payment_mode import FakePaymentMode, payment_gateway_state
    from app.core.security import create_access_token
    from app.models.billing import Invoice
    from app.models.catalog import Product
    from app.models.order import OrderItem
    from app.models.payment import PaymentAttempt
    from app.services.payment_service import compute_webhook_signature
    from app.services.wallet_service import credit_wallet_in_tx

    app = create_app()
    db = SessionLocal()
    cust = _make_user(db, role=UserRole.CUSTOMER)
    credit_wallet_in_tx(
        db,
        user_id=cust.id,
        amount=100_000,
        ledger_type=LedgerType.TOPUP,
        ref_type=LedgerRefType.PAYMENT_ATTEMPT,
        ref_id=uuid.uuid4(),
        description="Seeded funds for TC-PAY-014/015 DB test",
    )
    product = db.scalar(select(Product).where(Product.sku == "PULSA-REG-50K"))
    assert product is not None
    db.commit()
    token, _ = create_access_token(user_id=cust.id, role=cust.role)
    cust_id = cust.id
    prod_id = product.id
    db.close()

    prev_mode = payment_gateway_state.get_mode()
    payment_gateway_state.set_mode(FakePaymentMode.DELAYED_CALLBACK)
    try:
        with TestClient(app) as client:
            ord_res = client.post(
                "/orders",
                headers={"Authorization": f"Bearer {token}"},
                json={"items": [{"product_id": str(prod_id), "qty": 1}]},
            )
            assert ord_res.status_code == 201
            order_id = uuid.UUID(ord_res.json()["id"])

            pay_res = client.post(
                f"/orders/{order_id}/pay",
                headers={
                    "Authorization": f"Bearer {token}",
                    "Idempotency-Key": f"db-pay014-{order_id}",
                },
            )
            assert pay_res.status_code == 200
            attempt_id = uuid.UUID(pay_res.json()["attempt_id"])

            inspect_db = SessionLocal()
            try:
                attempt = inspect_db.get(PaymentAttempt, attempt_id)
                assert attempt is not None
                assert attempt.provider_ref is not None
                provider_ref = attempt.provider_ref
            finally:
                inspect_db.close()

            # TC-PAY-015: Send invalid signature -> 401 AND row committed in `payment_events` with signature_valid=False
            bad_evt_id = f"db-bad-sig-{uuid.uuid4().hex[:10]}"
            bad_cb = client.post(
                "/payments/callback",
                headers={"X-Webhook-Signature": "deadbeef"},
                json={
                    "provider_event_id": bad_evt_id,
                    "provider_ref": provider_ref,
                    "status": "PAID",
                },
            )
            assert bad_cb.status_code == 401
            assert bad_cb.json()["code"] == "WEBHOOK_SIGNATURE_INVALID"

            verify_db = SessionLocal()
            try:
                stored_bad = verify_db.scalar(
                    select(PaymentEvent).where(PaymentEvent.provider_event_id == bad_evt_id)
                )
                assert stored_bad is not None
                assert stored_bad.signature_valid is False
                assert stored_bad.processing_result == "REJECTED_INVALID_SIGNATURE"
                assert stored_bad.attempt_id == attempt_id
            finally:
                verify_db.close()

            # TC-PAY-014: Settle using ONLY `provider_ref` (no `attempt_id`) + `sha256=<hex>` prefix
            good_raw = json.dumps(
                {
                    "provider_event_id": f"db-good-ref-{uuid.uuid4().hex[:10]}",
                    "provider_ref": provider_ref,
                    "status": "PAID",
                }
            ).encode("utf-8")
            good_sig = f"sha256={compute_webhook_signature(good_raw)}"
            good_cb = client.post(
                "/payments/callback",
                content=good_raw,
                headers={
                    "Content-Type": "application/json",
                    "X-Webhook-Signature": good_sig,
                },
            )
            assert good_cb.status_code == 200
            assert good_cb.json()["processing_result"] == "PROCESSED_PAID"
            assert good_cb.json()["order_status"] == "PAID"
    finally:
        payment_gateway_state.set_mode(prev_mode)
        cleanup_db = SessionLocal()
        try:
            orders = list(
                cleanup_db.scalars(select(Order.id).where(Order.user_id == cust_id)).all()
            )
            wallets = list(
                cleanup_db.scalars(select(Wallet.id).where(Wallet.user_id == cust_id)).all()
            )
            attempts = list(
                cleanup_db.scalars(
                    select(PaymentAttempt.id).where(PaymentAttempt.user_id == cust_id)
                ).all()
            )
            if attempts:
                cleanup_db.execute(
                    text("ALTER TABLE payment_events DISABLE TRIGGER trg_payment_events_append_only")
                )
                cleanup_db.execute(
                    delete(PaymentEvent).where(PaymentEvent.attempt_id.in_(attempts))
                )
                cleanup_db.execute(
                    text("ALTER TABLE payment_events ENABLE TRIGGER trg_payment_events_append_only")
                )
                cleanup_db.execute(
                    delete(PaymentAttempt).where(PaymentAttempt.id.in_(attempts))
                )
            if wallets:
                cleanup_db.execute(
                    text("ALTER TABLE wallet_ledger DISABLE TRIGGER trg_wallet_ledger_immutable")
                )
                cleanup_db.execute(
                    delete(WalletLedger).where(WalletLedger.wallet_id.in_(wallets))
                )
                cleanup_db.execute(
                    text("ALTER TABLE wallet_ledger ENABLE TRIGGER trg_wallet_ledger_immutable")
                )
                cleanup_db.execute(delete(Wallet).where(Wallet.id.in_(wallets)))
            if orders:
                cleanup_db.execute(delete(Invoice).where(Invoice.order_id.in_(orders)))
                cleanup_db.execute(delete(OrderItem).where(OrderItem.order_id.in_(orders)))
                cleanup_db.execute(delete(Order).where(Order.id.in_(orders)))
            cleanup_db.execute(delete(User).where(User.id == cust_id))
            cleanup_db.commit()
        finally:
            cleanup_db.close()


def test_lsn_013_regression_webhook_callback_custom_validator_error_returns_422_not_500() -> None:
    """LSN-013 / TC-PAY-025: Validly signed callback failing a Pydantic @field_validator must return 422 VALIDATION_ERROR, never 500 TypeError on ctx.error."""
    import json

    from app.services.payment_service import compute_webhook_signature

    app = create_app()
    raw_body = json.dumps({"provider_event_id": "   ", "status": "PAID"}).encode("utf-8")
    sig = compute_webhook_signature(raw_body)

    with TestClient(app, raise_server_exceptions=False) as client:
        res = client.post(
            "/payments/callback",
            content=raw_body,
            headers={
                "Content-Type": "application/json",
                "X-Webhook-Signature": sig,
            },
        )
        assert res.status_code == 422, f"Expected 422, got {res.status_code}: {res.text}"
        body = res.json()
        assert body["code"] == "VALIDATION_ERROR"
        assert isinstance(body["details"]["errors"], list)
