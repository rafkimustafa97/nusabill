"""Phase 7 tests for fake payment gateway modes, mandatory Idempotency-Key, and HMAC callbacks."""

from collections.abc import Generator
from datetime import timedelta
import json
from pathlib import Path
import uuid

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import func, select

from app.core.clock import clock
from app.core.config import get_settings
from app.core.database import SessionLocal, engine
from app.core.payment_mode import payment_gateway_state
from app.core.security import create_access_token, hash_password
from app.main import create_app
from app.models.catalog import Product, Promo
from app.models.enums import (
    DiscountType,
    PaymentAttemptStatus,
    ProductCategory,
    UserRole,
    UserStatus,
)
from app.models.payment import PaymentAttempt, PaymentEvent
from app.models.user import User
from app.models.wallet import Wallet
from app.services.payment_service import compute_webhook_signature
from app.services.wallet_service import assert_wallet_invariant, topup_wallet_instant


@pytest.fixture(scope="module", autouse=True)
def ensure_migrated_schema() -> Generator[None, None, None]:
    """Ensure PostgreSQL schema is upgraded to head before payment tests."""
    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    engine.dispose()
    command.upgrade(cfg, "head")
    yield


@pytest.fixture(autouse=True)
def reset_clock_and_payment_mode() -> Generator[None, None, None]:
    """Guarantee every test starts and ends with clock offset=0 and payment mode='success'."""
    clock.reset()
    payment_gateway_state.reset()
    yield
    clock.reset()
    payment_gateway_state.reset()


@pytest.fixture
def pay_client() -> Generator[TestClient, None, None]:
    """Provide FastAPI TestClient for payment, callback, and test-hook endpoints."""
    get_settings.cache_clear()
    with TestClient(create_app()) as test_client:
        yield test_client
    get_settings.cache_clear()


def _create_payment_context() -> dict[str, object]:
    """Create an isolated customer with Rp200,000 balance, a Rp50,000 product, and a Rp10k promo."""
    suffix = uuid.uuid4().hex[:8].upper()
    now = clock.now()
    with SessionLocal() as db:
        user = User(
            email=f"pay.{suffix.lower()}@nusabill.test",
            password_hash=hash_password("Password123"),
            full_name="Payment Customer",
            role=UserRole.CUSTOMER,
            status=UserStatus.ACTIVE,
        )
        db.add(user)
        db.flush()

        wallet = Wallet(user_id=user.id, balance=0)
        product = Product(
            sku=f"PAY-PROD-{suffix}",
            name="Paket Data 50K",
            category=ProductCategory.DATA,
            price=50_000,
            validity_days=30,
            active=True,
        )
        promo = Promo(
            code=f"PAY10K-{suffix}",
            discount_type=DiscountType.FIXED,
            value=10_000,
            max_discount=None,
            min_spend=20_000,
            quota=3,
            used=0,
            valid_from=now - timedelta(hours=1),
            valid_to=now + timedelta(hours=1),
            active=True,
        )
        db.add_all([wallet, product, promo])
        db.commit()

        topup_wallet_instant(db, user_id=user.id, amount=200_000)
        tok, _ = create_access_token(user.id, user.role)

        return {
            "user_id": user.id,
            "wallet_id": wallet.id,
            "product_id": product.id,
            "promo_id": promo.id,
            "promo_code": promo.code,
            "headers": {"Authorization": f"Bearer {tok}"},
            "test_headers": {"X-Test-Secret": get_settings().test_secret},
        }


def _signed_callback_post(
    client: TestClient,
    body_dict: dict[str, object],
    *,
    override_signature: str | None = None,
):
    """Send raw JSON bytes to POST /payments/callback signed with HMAC-SHA256."""
    raw_bytes = json.dumps(body_dict, separators=(",", ":")).encode("utf-8")
    sig = (
        override_signature
        if override_signature is not None
        else compute_webhook_signature(raw_bytes)
    )
    headers = {"Content-Type": "application/json"}
    if sig != "":
        headers["X-Webhook-Signature"] = sig
    return client.post("/payments/callback", content=raw_bytes, headers=headers)


def test_mandatory_idempotency_key_replay_and_conflict_rules(
    pay_client: TestClient,
) -> None:
    """BR-02: Missing key -> 422; same key+payload -> idempotent 200; same key+diff payload -> 409."""
    ctx = _create_payment_context()
    headers = ctx["headers"]
    wallet_id = ctx["wallet_id"]
    prod_id = ctx["product_id"]

    ord_1 = pay_client.post(
        "/orders",
        headers=headers,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()
    ord_2 = pay_client.post(
        "/orders",
        headers=headers,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()

    # 1. Missing or blank Idempotency-Key header -> 422 VALIDATION_ERROR
    missing_key = pay_client.post(f"/orders/{ord_1['id']}/pay", headers=headers)
    assert missing_key.status_code == 422
    assert missing_key.json()["code"] == "VALIDATION_ERROR"

    blank_key = pay_client.post(
        f"/orders/{ord_1['id']}/pay",
        headers={**headers, "Idempotency-Key": "   "},
    )
    assert blank_key.status_code == 422
    assert blank_key.json()["code"] == "VALIDATION_ERROR"

    # 2. Valid first payment with Idempotency-Key + body note
    idem_key = f"pay-key-{uuid.uuid4().hex}"
    first_pay = pay_client.post(
        f"/orders/{ord_1['id']}/pay",
        headers={**headers, "Idempotency-Key": idem_key},
        json={"note": "checkout-attempt-1"},
    )
    assert first_pay.status_code == 200
    fp_body = first_pay.json()
    assert fp_body["attempt_status"] == "PAID"
    assert fp_body["order"]["status"] == "PAID"
    assert fp_body["wallet_balance"] == 150_000

    # 3. Exact retry (same Idempotency-Key + same order_id + same body) -> identical result, NO second debit!
    second_pay = pay_client.post(
        f"/orders/{ord_1['id']}/pay",
        headers={**headers, "Idempotency-Key": idem_key},
        json={"note": "checkout-attempt-1"},
    )
    assert second_pay.status_code == 200
    assert second_pay.json()["attempt_id"] == fp_body["attempt_id"]
    assert second_pay.json()["wallet_balance"] == 150_000

    with SessionLocal() as db:
        attempt_count = db.scalar(
            select(func.count(PaymentAttempt.id)).where(
                PaymentAttempt.order_id == uuid.UUID(ord_1["id"])
            )
        )
        assert attempt_count == 1
        assert_wallet_invariant(db, wallet_id)

    # 4a. Same Idempotency-Key on SAME order with DIFFERENT body payload -> 409 IDEMPOTENCY_CONFLICT
    diff_body = pay_client.post(
        f"/orders/{ord_1['id']}/pay",
        headers={**headers, "Idempotency-Key": idem_key},
        json={"note": "different-payload"},
    )
    assert diff_body.status_code == 409
    assert diff_body.json()["code"] == "IDEMPOTENCY_CONFLICT"

    # 4b. Same Idempotency-Key reused on DIFFERENT order -> 409 IDEMPOTENCY_CONFLICT
    diff_order = pay_client.post(
        f"/orders/{ord_2['id']}/pay",
        headers={**headers, "Idempotency-Key": idem_key},
        json={"note": "checkout-attempt-1"},
    )
    assert diff_order.status_code == 409
    assert diff_order.json()["code"] == "IDEMPOTENCY_CONFLICT"


def test_fail_and_timeout_modes_preserve_balance_promo_and_allow_safe_retry(
    pay_client: TestClient,
) -> None:
    """Modes `fail` and `timeout` record FAILED attempts/events, keep order PENDING_PAYMENT, and retry cleanly."""
    ctx = _create_payment_context()
    headers = ctx["headers"]
    test_headers = ctx["test_headers"]
    wallet_id = ctx["wallet_id"]
    prod_id = ctx["product_id"]
    promo_id = ctx["promo_id"]
    promo_code = ctx["promo_code"]

    # Endpoint /test/payment-mode requires X-Test-Secret (otherwise 404 NOT_FOUND)
    unauth_mode = pay_client.post("/test/payment-mode", json={"mode": "fail"})
    assert unauth_mode.status_code == 404

    order = pay_client.post(
        "/orders",
        headers=headers,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()
    oid = order["id"]
    pay_client.post(
        f"/orders/{oid}/apply-promo",
        headers=headers,
        json={"code": promo_code},
    )  # net total = 40,000

    # 1. Mode = fail -> attempt FAILED, balance stays 200,000, promo used stays 0, order PENDING_PAYMENT
    assert (
        pay_client.post(
            "/test/payment-mode",
            headers=test_headers,
            json={"mode": "fail"},
        ).status_code
        == 200
    )
    fail_key = f"fail-{uuid.uuid4().hex}"
    fail_res = pay_client.post(
        f"/orders/{oid}/pay",
        headers={**headers, "Idempotency-Key": fail_key},
    )
    assert fail_res.status_code == 200
    fb = fail_res.json()
    assert fb["attempt_status"] == "FAILED"
    assert fb["order"]["status"] == "PENDING_PAYMENT"
    assert fb["wallet_balance"] == 200_000

    # 2. Mode = timeout -> attempt FAILED (retriable), order stays PENDING_PAYMENT, balance intact
    assert (
        pay_client.post(
            "/test/payment-mode",
            headers=test_headers,
            json={"mode": "timeout"},
        ).status_code
        == 200
    )
    timeout_key = f"timeout-{uuid.uuid4().hex}"
    to_res = pay_client.post(
        f"/orders/{oid}/pay",
        headers={**headers, "Idempotency-Key": timeout_key},
    )
    assert to_res.status_code == 200
    tb = to_res.json()
    assert tb["attempt_status"] == "FAILED"
    assert tb["order"]["status"] == "PENDING_PAYMENT"
    assert tb["wallet_balance"] == 200_000

    with SessionLocal() as db:
        prm = db.get(Promo, promo_id)
        assert prm is not None and prm.used == 0

    # 3. Restore mode = success and retry with a fresh Idempotency-Key -> succeeds cleanly!
    pay_client.post(
        "/test/payment-mode",
        headers=test_headers,
        json={"mode": "success"},
    )
    ok_res = pay_client.post(
        f"/orders/{oid}/pay",
        headers={**headers, "Idempotency-Key": f"retry-ok-{uuid.uuid4().hex}"},
    )
    assert ok_res.status_code == 200
    ob = ok_res.json()
    assert ob["attempt_status"] == "PAID"
    assert ob["order"]["status"] == "PAID"
    assert ob["wallet_balance"] == 160_000

    with SessionLocal() as db:
        prm = db.get(Promo, promo_id)
        assert prm is not None and prm.used == 1
        attempts = list(
            db.scalars(
                select(PaymentAttempt)
                .where(PaymentAttempt.order_id == uuid.UUID(oid))
                .order_by(PaymentAttempt.created_at.asc())
            ).all()
        )
        assert [a.status for a in attempts] == [
            PaymentAttemptStatus.FAILED,
            PaymentAttemptStatus.FAILED,
            PaymentAttemptStatus.PAID,
        ]
        events_count = db.scalar(
            select(func.count(PaymentEvent.id)).where(
                PaymentEvent.attempt_id.in_([a.id for a in attempts])
            )
        )
        assert events_count == 3
        assert_wallet_invariant(db, wallet_id)


def test_delayed_callback_hmac_signature_duplicate_and_out_of_order_events(
    pay_client: TestClient,
) -> None:
    """Verify delayed-callback PENDING flow, BR-13 bad HMAC forensic logging, BR-11 dup, BR-12/BR-16."""
    ctx = _create_payment_context()
    headers = ctx["headers"]
    test_headers = ctx["test_headers"]
    wallet_id = ctx["wallet_id"]
    prod_id = ctx["product_id"]
    promo_id = ctx["promo_id"]
    promo_code = ctx["promo_code"]

    pay_client.post(
        "/test/payment-mode",
        headers=test_headers,
        json={"mode": "delayed-callback"},
    )

    order = pay_client.post(
        "/orders",
        headers=headers,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()
    oid = order["id"]
    pay_client.post(
        f"/orders/{oid}/apply-promo",
        headers=headers,
        json={"code": promo_code},
    )  # net total = 40,000

    # 1. First delayed-callback attempt -> PENDING, balance still 200,000, promo used still 0
    a1_res = pay_client.post(
        f"/orders/{oid}/pay",
        headers={**headers, "Idempotency-Key": f"async-1-{uuid.uuid4().hex}"},
    )
    assert a1_res.status_code == 200
    a1_id = a1_res.json()["attempt_id"]
    assert a1_res.json()["attempt_status"] == "PENDING"
    assert a1_res.json()["order"]["status"] == "PENDING_PAYMENT"
    assert a1_res.json()["wallet_balance"] == 200_000

    # 2. BR-16: Creating a second async attempt on same order cancels the stale PENDING a1!
    a2_res = pay_client.post(
        f"/orders/{oid}/pay",
        headers={**headers, "Idempotency-Key": f"async-2-{uuid.uuid4().hex}"},
    )
    assert a2_res.status_code == 200
    a2_id = a2_res.json()["attempt_id"]
    assert a2_id != a1_id

    with SessionLocal() as db:
        stale_a1 = db.get(PaymentAttempt, uuid.UUID(a1_id))
        assert stale_a1 is not None and stale_a1.status == PaymentAttemptStatus.CANCELLED

    # 3. BR-13: Webhook with INVALID HMAC signature is rejected 401 AND persisted in payment_events!
    bad_evt_id = f"evt-bad-sig-{uuid.uuid4().hex}"
    bad_sig_res = _signed_callback_post(
        pay_client,
        {
            "provider_event_id": bad_evt_id,
            "attempt_id": a2_id,
            "event_type": "payment.paid",
            "status": "PAID",
            "amount": 40_000,
        },
        override_signature="deadbeef" * 8,
    )
    assert bad_sig_res.status_code == 401
    assert bad_sig_res.json()["code"] == "WEBHOOK_SIGNATURE_INVALID"

    with SessionLocal() as db:
        forensic_ev = db.scalar(
            select(PaymentEvent).where(PaymentEvent.provider_event_id == bad_evt_id)
        )
        assert forensic_ev is not None
        assert forensic_ev.signature_valid is False
        assert forensic_ev.processing_result == "REJECTED_INVALID_SIGNATURE"

        still_pending = db.get(PaymentAttempt, uuid.UUID(a2_id))
        assert still_pending is not None and still_pending.status == PaymentAttemptStatus.PENDING

    # 4. Valid HMAC callback settles a2 -> PAID, debits wallet Rp40,000, consumes promo `used = 1`
    paid_evt_id = f"evt-paid-{uuid.uuid4().hex}"
    cb_payload = {
        "provider_event_id": paid_evt_id,
        "attempt_id": a2_id,
        "event_type": "payment.paid",
        "status": "PAID",
        "amount": 40_000,
    }
    cb_ok = _signed_callback_post(pay_client, cb_payload)
    assert cb_ok.status_code == 200
    cb_body = cb_ok.json()
    assert cb_body["duplicate"] is False
    assert cb_body["attempt_status"] == "PAID"
    assert cb_body["order_status"] == "PAID"

    assert pay_client.get("/me/wallet", headers=headers).json()["balance"] == 160_000

    # 5. BR-11: Duplicate callback (exact same `provider_event_id`) is a safe no-op (no double charge!)
    cb_dup = _signed_callback_post(pay_client, cb_payload)
    assert cb_dup.status_code == 200
    assert cb_dup.json()["duplicate"] is True
    assert pay_client.get("/me/wallet", headers=headers).json()["balance"] == 160_000

    # 6. BR-12: Out-of-order late PENDING or FAILED callback with NEW event_id cannot revert PAID status!
    late_regress = _signed_callback_post(
        pay_client,
        {
            "provider_event_id": f"evt-late-pending-{uuid.uuid4().hex}",
            "attempt_id": a2_id,
            "event_type": "payment.pending",
            "status": "PENDING",
            "amount": 40_000,
        },
    )
    assert late_regress.status_code == 200
    assert late_regress.json()["processing_result"] == "IGNORED_TERMINAL_PAID"
    assert late_regress.json()["attempt_status"] == "PAID"
    assert late_regress.json()["order_status"] == "PAID"

    with SessionLocal() as db:
        prm = db.get(Promo, promo_id)
        assert prm is not None and prm.used == 1
        assert_wallet_invariant(db, wallet_id)

    inv = pay_client.get("/test/invariants", headers=test_headers)
    assert inv.status_code == 200 and inv.json()["ok"] is True
