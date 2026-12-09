"""Phase 5 tests for orders, explicit state machine transitions, BR-07, expiry, and pay concurrency."""

from collections.abc import Generator
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
import threading
import uuid

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select

from app.core.clock import clock
from app.core.config import get_settings
from app.core.database import SessionLocal, engine
from app.core.errors import AppError
from app.core.security import create_access_token, hash_password
from app.main import create_app
from app.models.catalog import Product
from app.models.enums import OrderStatus, ProductCategory, UserRole, UserStatus
from app.models.order import Order
from app.models.user import User
from app.models.wallet import Wallet
from app.services.order_service import pay_order_with_wallet
from app.services.order_state import (
    ORDER_TRANSITIONS,
    TransitionActor,
    validate_order_transition,
)
from app.services.wallet_service import assert_wallet_invariant, topup_wallet_instant


@pytest.fixture(scope="module", autouse=True)
def ensure_migrated_schema() -> Generator[None, None, None]:
    """Ensure PostgreSQL schema is upgraded to head before order tests."""
    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    engine.dispose()
    command.upgrade(cfg, "head")
    yield


@pytest.fixture(autouse=True)
def reset_virtual_clock() -> Generator[None, None, None]:
    """Reset virtual clock offset before and after every order test."""
    clock.reset()
    yield
    clock.reset()


@pytest.fixture
def order_client() -> Generator[TestClient, None, None]:
    """Provide FastAPI TestClient for order and test-hook endpoints."""
    get_settings.cache_clear()
    with TestClient(create_app()) as test_client:
        yield test_client
    get_settings.cache_clear()


def _setup_actors_and_products() -> dict[str, object]:
    """Create isolated Customer A, Customer B, CS, Admin, and 2 catalog products."""
    suffix = uuid.uuid4().hex[:8]
    with SessionLocal() as db:
        pw = hash_password("Password123")
        cust_a = User(
            email=f"ord.a.{suffix}@nusabill.test",
            password_hash=pw,
            full_name="Customer A",
            role=UserRole.CUSTOMER,
            status=UserStatus.ACTIVE,
        )
        cust_b = User(
            email=f"ord.b.{suffix}@nusabill.test",
            password_hash=pw,
            full_name="Customer B",
            role=UserRole.CUSTOMER,
            status=UserStatus.ACTIVE,
        )
        cs = User(
            email=f"ord.cs.{suffix}@nusabill.test",
            password_hash=pw,
            full_name="CS Agent",
            role=UserRole.CS,
            status=UserStatus.ACTIVE,
        )
        admin = User(
            email=f"ord.adm.{suffix}@nusabill.test",
            password_hash=pw,
            full_name="Admin User",
            role=UserRole.ADMIN,
            status=UserStatus.ACTIVE,
        )
        db.add_all([cust_a, cust_b, cs, admin])
        db.flush()

        wal_a = Wallet(user_id=cust_a.id, balance=0)
        wal_b = Wallet(user_id=cust_b.id, balance=0)
        prod_active = Product(
            sku=f"ORD-DATA-{suffix.upper()}",
            name="Order Test Data 5GB",
            description="Active test product",
            category=ProductCategory.DATA,
            price=25_000,
            validity_days=7,
            active=True,
        )
        prod_inactive = Product(
            sku=f"ORD-OFF-{suffix.upper()}",
            name="Inactive Product",
            description="Inactive test product",
            category=ProductCategory.PULSA,
            price=10_000,
            validity_days=7,
            active=False,
        )
        db.add_all([wal_a, wal_b, prod_active, prod_inactive])
        db.commit()

        tok_a, _ = create_access_token(cust_a.id, cust_a.role)
        tok_b, _ = create_access_token(cust_b.id, cust_b.role)
        tok_cs, _ = create_access_token(cs.id, cs.role)
        tok_adm, _ = create_access_token(admin.id, admin.role)

        return {
            "cust_a_id": cust_a.id,
            "cust_b_id": cust_b.id,
            "cs_id": cs.id,
            "wal_a_id": wal_a.id,
            "prod_active_id": prod_active.id,
            "prod_inactive_id": prod_inactive.id,
            "headers_a": {"Authorization": f"Bearer {tok_a}"},
            "headers_b": {"Authorization": f"Bearer {tok_b}"},
            "headers_cs": {"Authorization": f"Bearer {tok_cs}"},
            "headers_admin": {"Authorization": f"Bearer {tok_adm}"},
        }


def test_order_state_transition_table_completeness_and_invalid_edges() -> None:
    """Verify all 11 valid transitions and reject every invalid/terminal transition with 409."""
    assert len(ORDER_TRANSITIONS) == 11

    valid_cases = [
        (OrderStatus.DRAFT, OrderStatus.PENDING_PAYMENT, TransitionActor.CUSTOMER),
        (OrderStatus.DRAFT, OrderStatus.CANCELLED, TransitionActor.CUSTOMER),
        (OrderStatus.PENDING_PAYMENT, OrderStatus.PAID, TransitionActor.CUSTOMER),
        (OrderStatus.PENDING_PAYMENT, OrderStatus.CANCELLED, TransitionActor.CS),
        (OrderStatus.PENDING_PAYMENT, OrderStatus.EXPIRED, TransitionActor.SYSTEM),
        (OrderStatus.PAID, OrderStatus.PROCESSING, TransitionActor.CS),
        (OrderStatus.PROCESSING, OrderStatus.COMPLETED, TransitionActor.ADMIN),
        (OrderStatus.PAID, OrderStatus.REFUND_REQUESTED, TransitionActor.CUSTOMER),
        (OrderStatus.COMPLETED, OrderStatus.REFUND_REQUESTED, TransitionActor.CS),
        (OrderStatus.REFUND_REQUESTED, OrderStatus.REFUNDED, TransitionActor.CS),
        (OrderStatus.REFUND_REQUESTED, OrderStatus.REFUND_REJECTED, TransitionActor.ADMIN),
    ]
    for src, dst, actor in valid_cases:
        rule = validate_order_transition(src, dst, actor)
        assert rule.from_status == src and rule.to_status == dst

    invalid_edges = [
        (OrderStatus.DRAFT, OrderStatus.PAID),
        (OrderStatus.DRAFT, OrderStatus.COMPLETED),
        (OrderStatus.PENDING_PAYMENT, OrderStatus.PROCESSING),
        (OrderStatus.PENDING_PAYMENT, OrderStatus.COMPLETED),
        (OrderStatus.PAID, OrderStatus.COMPLETED),  # state skip forbidden!
        (OrderStatus.PAID, OrderStatus.CANCELLED),
        (OrderStatus.PROCESSING, OrderStatus.CANCELLED),
        (OrderStatus.PROCESSING, OrderStatus.REFUND_REQUESTED),
        (OrderStatus.COMPLETED, OrderStatus.CANCELLED),
        (OrderStatus.CANCELLED, OrderStatus.PENDING_PAYMENT),
        (OrderStatus.CANCELLED, OrderStatus.PAID),
        (OrderStatus.EXPIRED, OrderStatus.PAID),
        (OrderStatus.EXPIRED, OrderStatus.CANCELLED),
        (OrderStatus.REFUNDED, OrderStatus.REFUND_REQUESTED),
        (OrderStatus.REFUND_REJECTED, OrderStatus.REFUND_REQUESTED),  # terminal per ADR-004
        (OrderStatus.PAID, OrderStatus.PAID),
    ]
    for src, dst in invalid_edges:
        with pytest.raises(AppError) as exc_info:
            validate_order_transition(src, dst, TransitionActor.ADMIN)
        assert exc_info.value.status_code == 409
        assert exc_info.value.code == "INVALID_STATE_TRANSITION"

    # Valid edge in graph, but disallowed actor -> 403 FORBIDDEN
    with pytest.raises(AppError) as forbidden_exc:
        validate_order_transition(
            OrderStatus.PAID,
            OrderStatus.PROCESSING,
            TransitionActor.CUSTOMER,
        )
    assert forbidden_exc.value.status_code == 403
    assert forbidden_exc.value.code == "FORBIDDEN"


def test_full_valid_lifecycle_draft_submit_pay_fulfill_and_cancellations(
    order_client: TestClient,
) -> None:
    """Test DRAFT -> PENDING_PAYMENT -> PAID -> PROCESSING -> COMPLETED & cancel paths via API."""
    ctx = _setup_actors_and_products()
    cust_a_id = ctx["cust_a_id"]
    wal_a_id = ctx["wal_a_id"]
    prod_id = ctx["prod_active_id"]
    headers_a = ctx["headers_a"]
    headers_cs = ctx["headers_cs"]

    with SessionLocal() as db:
        topup_wallet_instant(db, user_id=cust_a_id, amount=200_000)

    # 1. Create DRAFT order (client sends fake unit_price=1 which server MUST ignore!)
    draft_res = order_client.post(
        "/orders",
        headers=headers_a,
        json={
            "as_draft": True,
            "items": [
                {"product_id": str(prod_id), "qty": 1, "unit_price": 1, "price": 1},
                {"product_id": str(prod_id), "qty": 2, "unit_price": 1},
            ],
        },
    )
    assert draft_res.status_code == 201
    draft_order = draft_res.json()
    order_id = draft_order["id"]
    assert draft_order["status"] == "DRAFT"
    assert draft_order["expires_at"] is None
    assert len(draft_order["items"]) == 1
    assert draft_order["items"][0]["qty"] == 3
    assert draft_order["items"][0]["unit_price"] == 25_000
    assert draft_order["subtotal"] == 75_000
    assert draft_order["total"] == 75_000

    # Paying a DRAFT order directly is rejected (409 INVALID_STATE_TRANSITION)
    pay_draft = order_client.post(
        f"/orders/{order_id}/pay",
        headers={**headers_a, "Idempotency-Key": f"idem-{uuid.uuid4().hex}"},
    )
    assert pay_draft.status_code == 409
    assert pay_draft.json()["code"] == "INVALID_STATE_TRANSITION"

    # Submit DRAFT -> PENDING_PAYMENT
    sub_res = order_client.post(f"/orders/{order_id}/submit", headers=headers_a)
    assert sub_res.status_code == 200
    assert sub_res.json()["status"] == "PENDING_PAYMENT"
    assert sub_res.json()["expires_at"] is not None

    # Pay PENDING_PAYMENT -> PAID
    pay_res = order_client.post(
        f"/orders/{order_id}/pay",
        headers={**headers_a, "Idempotency-Key": f"idem-{uuid.uuid4().hex}"},
    )
    assert pay_res.status_code == 200
    pay_body = pay_res.json()
    assert pay_body["order"]["status"] == "PAID"
    assert pay_body["order"]["paid_at"] is not None
    assert pay_body["wallet_balance"] == 125_000

    # Cancelling a PAID order is rejected (409 INVALID_STATE_TRANSITION)
    cancel_paid = order_client.post(f"/orders/{order_id}/cancel", headers=headers_a)
    assert cancel_paid.status_code == 409
    assert cancel_paid.json()["code"] == "INVALID_STATE_TRANSITION"

    # Skipping PAID -> COMPLETED directly is rejected (409 INVALID_STATE_TRANSITION)
    skip_res = order_client.post(
        f"/orders/{order_id}/status",
        headers=headers_cs,
        json={"status": "COMPLETED"},
    )
    assert skip_res.status_code == 409
    assert skip_res.json()["code"] == "INVALID_STATE_TRANSITION"

    # PAID -> PROCESSING -> COMPLETED succeeds via CS
    proc_res = order_client.post(
        f"/orders/{order_id}/status",
        headers=headers_cs,
        json={"status": "PROCESSING"},
    )
    assert proc_res.status_code == 200
    assert proc_res.json()["status"] == "PROCESSING"

    comp_res = order_client.post(
        f"/orders/{order_id}/status",
        headers=headers_cs,
        json={"status": "COMPLETED"},
    )
    assert comp_res.status_code == 200
    assert comp_res.json()["status"] == "COMPLETED"

    # 2. DRAFT -> CANCELLED and PENDING_PAYMENT -> CANCELLED
    d2 = order_client.post(
        "/orders",
        headers=headers_a,
        json={"as_draft": True, "items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()
    c_d2 = order_client.post(f"/orders/{d2['id']}/cancel", headers=headers_a)
    assert c_d2.status_code == 200
    assert c_d2.json()["status"] == "CANCELLED"

    p3 = order_client.post(
        "/orders",
        headers=headers_a,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()
    c_p3 = order_client.post(f"/orders/{p3['id']}/cancel", headers=headers_a)
    assert c_p3.status_code == 200
    assert c_p3.json()["status"] == "CANCELLED"

    with SessionLocal() as db:
        assert_wallet_invariant(db, wal_a_id)


def test_br07_customer_isolation_cs_on_behalf_creation_and_list_filters(
    order_client: TestClient,
) -> None:
    """Verify BR-07 404 isolation, CS creation on behalf of customer, and GET /orders filters."""
    ctx = _setup_actors_and_products()
    cust_a_id = ctx["cust_a_id"]
    cust_b_id = ctx["cust_b_id"]
    cs_id = ctx["cs_id"]
    prod_id = ctx["prod_active_id"]
    inactive_id = ctx["prod_inactive_id"]
    headers_a = ctx["headers_a"]
    headers_b = ctx["headers_b"]
    headers_cs = ctx["headers_cs"]

    # Inactive product -> 404 NOT_FOUND
    inactive_res = order_client.post(
        "/orders",
        headers=headers_a,
        json={"items": [{"product_id": str(inactive_id), "qty": 1}]},
    )
    assert inactive_res.status_code == 404
    assert inactive_res.json()["code"] == "NOT_FOUND"

    # CUSTOMER specifying customer_id -> 403 FORBIDDEN
    cust_on_behalf = order_client.post(
        "/orders",
        headers=headers_a,
        json={
            "customer_id": str(cust_b_id),
            "items": [{"product_id": str(prod_id), "qty": 1}],
        },
    )
    assert cust_on_behalf.status_code == 403
    assert cust_on_behalf.json()["code"] == "FORBIDDEN"

    # CS creating order without customer_id -> 422 VALIDATION_ERROR
    cs_no_cust = order_client.post(
        "/orders",
        headers=headers_cs,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    )
    assert cs_no_cust.status_code == 422
    assert cs_no_cust.json()["code"] == "VALIDATION_ERROR"

    # CS creating order ON BEHALF OF Customer A -> user_id = A, created_by = CS
    t0 = clock.now()
    cs_order_res = order_client.post(
        "/orders",
        headers=headers_cs,
        json={
            "customer_id": str(cust_a_id),
            "items": [{"product_id": str(prod_id), "qty": 2}],
        },
    )
    assert cs_order_res.status_code == 201
    order_a = cs_order_res.json()
    assert order_a["user_id"] == str(cust_a_id)
    assert order_a["created_by"] == str(cs_id)

    # BR-07: Customer B accessing, paying, or cancelling Customer A's order gets 404 NOT_FOUND
    for method, suffix_path in (
        ("GET", ""),
        ("POST", "/pay"),
        ("POST", "/cancel"),
    ):
        req_headers = (
            {**headers_b, "Idempotency-Key": f"idem-{uuid.uuid4().hex}"}
            if suffix_path == "/pay"
            else headers_b
        )
        res_b = order_client.request(
            method,
            f"/orders/{order_a['id']}{suffix_path}",
            headers=req_headers,
        )
        assert res_b.status_code == 404
        assert res_b.json()["code"] == "NOT_FOUND"

    # Customer B sees 0 orders in GET /orders; Customer A sees 1; CS sees all (filtered by customer_id)
    list_b = order_client.get("/orders", headers=headers_b)
    assert list_b.status_code == 200
    assert list_b.json()["total"] == 0

    list_a = order_client.get(
        "/orders",
        headers=headers_a,
        params={
            "status": "PENDING_PAYMENT",
            "date_from": (t0 - timedelta(minutes=1)).isoformat(),
            "date_to": (t0 + timedelta(minutes=1)).isoformat(),
        },
    )
    assert list_a.status_code == 200
    assert list_a.json()["total"] == 1
    assert list_a.json()["items"][0]["id"] == order_a["id"]

    list_cs = order_client.get(
        f"/orders?customer_id={cust_a_id}&status=PENDING_PAYMENT",
        headers=headers_cs,
    )
    assert list_cs.status_code == 200
    assert list_cs.json()["total"] == 1


def test_insufficient_balance_expiry_job_realtime_expiry_and_concurrent_pay(
    order_client: TestClient,
) -> None:
    """Verify INSUFFICIENT_BALANCE rollback, 15m expiry via /test/run-expiry, and parallel pay safety."""
    ctx = _setup_actors_and_products()
    cust_a_id = ctx["cust_a_id"]
    wal_a_id = ctx["wal_a_id"]
    prod_id = ctx["prod_active_id"]
    headers_a = ctx["headers_a"]
    test_secret = get_settings().test_secret

    # Top up Rp15,000 while product costs Rp25,000
    with SessionLocal() as db:
        topup_wallet_instant(db, user_id=cust_a_id, amount=15_000)

    ord_1 = order_client.post(
        "/orders",
        headers=headers_a,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()

    # 1. Insufficient balance -> 409 INSUFFICIENT_BALANCE, order stays PENDING_PAYMENT, balance intact
    short_pay = order_client.post(
        f"/orders/{ord_1['id']}/pay",
        headers={**headers_a, "Idempotency-Key": f"idem-{uuid.uuid4().hex}"},
    )
    assert short_pay.status_code == 409
    assert short_pay.json()["code"] == "INSUFFICIENT_BALANCE"

    check_ord_1 = order_client.get(f"/orders/{ord_1['id']}", headers=headers_a).json()
    assert check_ord_1["status"] == "PENDING_PAYMENT"
    assert order_client.get("/me/wallet", headers=headers_a).json()["balance"] == 15_000

    # 2. Advance clock +15m 1s and call POST /test/run-expiry -> order becomes EXPIRED
    clock.advance(15 * 60 + 1)
    fresh_tok, _ = create_access_token(cust_a_id, UserRole.CUSTOMER)
    fresh_headers_a = {"Authorization": f"Bearer {fresh_tok}"}

    exp_job = order_client.post(
        "/test/run-expiry",
        headers={"X-Test-Secret": test_secret},
    )
    assert exp_job.status_code == 200
    assert ord_1["id"] in exp_job.json()["expired_order_ids"]

    expired_detail = order_client.get(
        f"/orders/{ord_1['id']}",
        headers=fresh_headers_a,
    ).json()
    assert expired_detail["status"] == "EXPIRED"

    # 3. Real-time expiry guard: create ord_2, top up Rp100k, shift +16m WITHOUT calling /test/run-expiry
    with SessionLocal() as db:
        topup_wallet_instant(db, user_id=cust_a_id, amount=100_000)

    ord_2 = order_client.post(
        "/orders",
        headers=fresh_headers_a,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()

    clock.advance(16 * 60)
    tok_3, _ = create_access_token(cust_a_id, UserRole.CUSTOMER)
    headers_3 = {"Authorization": f"Bearer {tok_3}"}

    late_pay = order_client.post(
        f"/orders/{ord_2['id']}/pay",
        headers={**headers_3, "Idempotency-Key": f"idem-{uuid.uuid4().hex}"},
    )
    assert late_pay.status_code == 409
    assert late_pay.json()["code"] == "INVALID_STATE_TRANSITION"

    # Order 2 was transitioned to EXPIRED and wallet balance remained Rp115,000 untouched
    assert (
        order_client.get(f"/orders/{ord_2['id']}", headers=headers_3).json()["status"]
        == "EXPIRED"
    )
    assert order_client.get("/me/wallet", headers=headers_3).json()["balance"] == 115_000

    # 4. Concurrent double-pay test: 2 threads simultaneously pay the SAME Rp25,000 order
    ord_3 = order_client.post(
        "/orders",
        headers=headers_3,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()
    ord_3_uuid = uuid.UUID(ord_3["id"])

    barrier = threading.Barrier(2)

    def pay_worker() -> str:
        with SessionLocal() as thread_db:
            user = thread_db.get(User, cust_a_id)
            assert user is not None
            barrier.wait(timeout=10)
            try:
                pay_order_with_wallet(
                    thread_db,
                    user,
                    ord_3_uuid,
                    idempotency_key=f"idem-{uuid.uuid4().hex}",
                )
                return "PAID"
            except AppError as exc:
                thread_db.rollback()
                return exc.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(lambda _: pay_worker(), range(2)))

    assert sorted(outcomes) == ["INVALID_STATE_TRANSITION", "PAID"]

    with SessionLocal() as db:
        assert_wallet_invariant(db, wal_a_id)
        final_order = db.get(Order, ord_3_uuid)
        assert final_order is not None and final_order.status == OrderStatus.PAID
        final_wallet = db.get(Wallet, wal_a_id)
        assert final_wallet is not None and final_wallet.balance == 90_000

    inv = order_client.get(
        "/test/invariants",
        headers={"X-Test-Secret": test_secret},
    )
    assert inv.status_code == 200
    assert inv.json()["ok"] is True
