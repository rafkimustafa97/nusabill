"""Phase 6 table-driven, priority, atomic quota concurrency, and Admin CRUD promo tests."""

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
from app.models.billing import AuditLog
from app.models.catalog import Product, Promo
from app.models.enums import (
    DiscountType,
    OrderStatus,
    ProductCategory,
    UserRole,
    UserStatus,
)
from app.models.order import Order
from app.models.user import User
from app.models.wallet import Wallet
from app.services.order_service import pay_order_with_wallet
from app.services.promo_service import (
    calculate_promo_discount,
    release_promo_on_refund_in_tx,
)
from app.services.seed_service import SEED_PROMOS, seed_promos
from app.services.wallet_service import assert_wallet_invariant, topup_wallet_instant


@pytest.fixture(scope="module", autouse=True)
def ensure_migrated_schema() -> Generator[None, None, None]:
    """Ensure PostgreSQL schema is upgraded to head before promo tests."""
    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    engine.dispose()
    command.upgrade(cfg, "head")
    yield


@pytest.fixture(autouse=True)
def reset_virtual_clock() -> Generator[None, None, None]:
    """Reset virtual clock offset before and after every promo test."""
    clock.reset()
    yield
    clock.reset()


@pytest.fixture
def promo_client() -> Generator[TestClient, None, None]:
    """Provide FastAPI TestClient for promo and order endpoints."""
    get_settings.cache_clear()
    with TestClient(create_app()) as test_client:
        yield test_client
    get_settings.cache_clear()


def _create_promo_test_context() -> dict[str, object]:
    """Create isolated Customer A, Customer B, CS, Admin, and a unit Rp1 product for exact subtotals."""
    suffix = uuid.uuid4().hex[:8]
    with SessionLocal() as db:
        pw = hash_password("Password123")
        cust_a = User(
            email=f"prm.a.{suffix}@nusabill.test",
            password_hash=pw,
            full_name="Promo Customer A",
            role=UserRole.CUSTOMER,
            status=UserStatus.ACTIVE,
        )
        cust_b = User(
            email=f"prm.b.{suffix}@nusabill.test",
            password_hash=pw,
            full_name="Promo Customer B",
            role=UserRole.CUSTOMER,
            status=UserStatus.ACTIVE,
        )
        cs = User(
            email=f"prm.cs.{suffix}@nusabill.test",
            password_hash=pw,
            full_name="Promo CS",
            role=UserRole.CS,
            status=UserStatus.ACTIVE,
        )
        admin = User(
            email=f"prm.adm.{suffix}@nusabill.test",
            password_hash=pw,
            full_name="Promo Admin",
            role=UserRole.ADMIN,
            status=UserStatus.ACTIVE,
        )
        db.add_all([cust_a, cust_b, cs, admin])
        db.flush()

        wal_a = Wallet(user_id=cust_a.id, balance=0)
        wal_b = Wallet(user_id=cust_b.id, balance=0)
        prod_25k = Product(
            sku=f"PRM-25K-{suffix.upper()}",
            name="Paket Promo 25K",
            category=ProductCategory.DATA,
            price=25_000,
            validity_days=7,
            active=True,
        )
        db.add_all([wal_a, wal_b, prod_25k])
        db.commit()

        tok_a, _ = create_access_token(cust_a.id, cust_a.role)
        tok_b, _ = create_access_token(cust_b.id, cust_b.role)
        tok_cs, _ = create_access_token(cs.id, cs.role)
        tok_adm, _ = create_access_token(admin.id, admin.role)

        return {
            "suffix": suffix.upper(),
            "cust_a_id": cust_a.id,
            "cust_b_id": cust_b.id,
            "wal_a_id": wal_a.id,
            "wal_b_id": wal_b.id,
            "prod_25k_id": prod_25k.id,
            "headers_a": {"Authorization": f"Bearer {tok_a}"},
            "headers_b": {"Authorization": f"Bearer {tok_b}"},
            "headers_cs": {"Authorization": f"Bearer {tok_cs}"},
            "headers_admin": {"Authorization": f"Bearer {tok_adm}"},
        }


# Exact 14 valid calculation rows matching Section 5 of docs/PROMO_RULES.md
PROMO_CALCULATION_TABLE = [
    # (row_no, subtotal, discount_type, value, max_discount, min_spend, expected_discount, expected_total)
    (1, 50_000, DiscountType.PERCENT, 1_000, None, 20_000, 5_000, 45_000),
    (2, 300_000, DiscountType.PERCENT, 1_000, 25_000, 20_000, 25_000, 275_000),
    (3, 250_000, DiscountType.PERCENT, 1_000, 25_000, 20_000, 25_000, 225_000),
    (4, 15_555, DiscountType.PERCENT, 1_000, None, 0, 1_555, 14_000),
    (5, 19_999, DiscountType.PERCENT, 1_500, None, 0, 2_999, 17_000),
    (6, 9_999, DiscountType.PERCENT, 1, None, 0, 0, 9_999),
    (7, 10_000, DiscountType.PERCENT, 1, None, 0, 1, 9_999),
    (8, 15_500, DiscountType.PERCENT, 70, None, 0, 108, 15_392),
    (9, 75_000, DiscountType.PERCENT, 10_000, None, 50_000, 75_000, 0),
    (10, 75_000, DiscountType.PERCENT, 10_000, 20_000, 50_000, 20_000, 55_000),
    (11, 20_000, DiscountType.PERCENT, 1_250, 50_000, 20_000, 2_500, 17_500),
    (12, 80_000, DiscountType.FIXED, 15_000, None, 50_000, 15_000, 65_000),
    (13, 15_000, DiscountType.FIXED, 15_000, None, 15_000, 15_000, 0),
    (14, 12_000, DiscountType.FIXED, 25_000, None, 0, 12_000, 0),
]


@pytest.mark.parametrize(
    (
        "row_no",
        "subtotal",
        "discount_type",
        "value",
        "max_discount",
        "min_spend",
        "expected_discount",
        "expected_total",
    ),
    PROMO_CALCULATION_TABLE,
)
def test_table_driven_promo_calculations_match_docs_matrix(
    promo_client: TestClient,
    row_no: int,
    subtotal: int,
    discount_type: DiscountType,
    value: int,
    max_discount: int | None,
    min_spend: int,
    expected_discount: int,
    expected_total: int,
) -> None:
    """Verify rows 1..14 of docs/PROMO_RULES.md both in pure unit math and via POST /apply-promo."""
    assert (
        calculate_promo_discount(
            subtotal=subtotal,
            discount_type=discount_type,
            value=value,
            max_discount=max_discount,
        )
        == expected_discount
    ), f"Row {row_no} pure calculation mismatch"

    ctx = _create_promo_test_context()
    headers_a = ctx["headers_a"]
    headers_admin = ctx["headers_admin"]
    suffix = ctx["suffix"]
    now = clock.now()

    with SessionLocal() as db:
        exact_prod = Product(
            sku=f"EXACT-{row_no}-{suffix}",
            name=f"Exact Subtotal Product {row_no}",
            category=ProductCategory.VOUCHER,
            price=subtotal,
            validity_days=30,
            active=True,
        )
        db.add(exact_prod)
        db.commit()
        exact_prod_id = exact_prod.id

    code = f"ROW{row_no}-{suffix}"
    create_prm = promo_client.post(
        "/admin/promos",
        headers=headers_admin,
        json={
            "code": code,
            "discount_type": discount_type.value,
            "value": value,
            "max_discount": max_discount,
            "min_spend": min_spend,
            "quota": 10,
            "valid_from": (now - timedelta(hours=1)).isoformat(),
            "valid_to": (now + timedelta(hours=1)).isoformat(),
            "active": True,
        },
    )
    assert create_prm.status_code == 201

    ord_res = promo_client.post(
        "/orders",
        headers=headers_a,
        json={"items": [{"product_id": str(exact_prod_id), "qty": 1}]},
    ).json()

    apply_res = promo_client.post(
        f"/orders/{ord_res['id']}/apply-promo",
        headers=headers_a,
        json={"code": code.lower()},  # verify case-insensitive lookup
    )
    assert apply_res.status_code == 200
    applied = apply_res.json()
    assert applied["subtotal"] == subtotal
    assert applied["discount"] == expected_discount
    assert applied["total"] == expected_total


def test_validation_priority_order_and_date_window_boundaries(
    promo_client: TestClient,
) -> None:
    """Verify strict error order (NOT_FOUND -> EXPIRED -> QUOTA -> MIN_SPEND) and Row 15 boundary."""
    ctx = _create_promo_test_context()
    headers_a = ctx["headers_a"]
    suffix = ctx["suffix"]
    now = clock.now()

    with SessionLocal() as db:
        prod_19999 = Product(
            sku=f"P19999-{suffix}",
            name="Boundary Rp19.999",
            category=ProductCategory.PULSA,
            price=19_999,
            validity_days=7,
            active=True,
        )
        # 1. Inactive + expired + exhausted + high min_spend -> MUST return 404 NOT_FOUND
        p_inactive = Promo(
            code=f"INACT-{suffix}",
            discount_type=DiscountType.PERCENT,
            value=1_000,
            max_discount=None,
            min_spend=100_000,
            quota=5,
            used=5,
            valid_from=now - timedelta(days=10),
            valid_to=now - timedelta(days=5),
            active=False,
        )
        # 2. Active + expired + exhausted + high min_spend -> MUST return 422 PROMO_EXPIRED
        p_expired = Promo(
            code=f"EXP-{suffix}",
            discount_type=DiscountType.PERCENT,
            value=1_000,
            max_discount=None,
            min_spend=100_000,
            quota=5,
            used=5,
            valid_from=now - timedelta(days=10),
            valid_to=now - timedelta(seconds=1),
            active=True,
        )
        # 3. Active + not yet started (valid_from in future) -> MUST return 422 PROMO_EXPIRED
        p_future = Promo(
            code=f"FUT-{suffix}",
            discount_type=DiscountType.PERCENT,
            value=1_000,
            max_discount=None,
            min_spend=0,
            quota=5,
            used=0,
            valid_from=now + timedelta(minutes=10),
            valid_to=now + timedelta(days=1),
            active=True,
        )
        # 4. Active + valid window + exhausted + high min_spend -> MUST return 422 PROMO_QUOTA_EXHAUSTED
        p_exhausted = Promo(
            code=f"EXH-{suffix}",
            discount_type=DiscountType.PERCENT,
            value=1_000,
            max_discount=None,
            min_spend=100_000,
            quota=5,
            used=5,
            valid_from=now - timedelta(days=1),
            valid_to=now + timedelta(days=1),
            active=True,
        )
        # 5. Row 15 of docs/PROMO_RULES.md: subtotal 19,999 < min_spend 20,000 -> 422 PROMO_MIN_SPEND
        p_minspend = Promo(
            code=f"MIN20K-{suffix}",
            discount_type=DiscountType.PERCENT,
            value=1_000,
            max_discount=25_000,
            min_spend=20_000,
            quota=5,
            used=0,
            valid_from=now - timedelta(days=1),
            valid_to=now + timedelta(days=1),
            active=True,
        )
        db.add_all([prod_19999, p_inactive, p_expired, p_future, p_exhausted, p_minspend])
        db.commit()
        prod_19999_id = prod_19999.id

    order = promo_client.post(
        "/orders",
        headers=headers_a,
        json={"items": [{"product_id": str(prod_19999_id), "qty": 1}]},
    ).json()
    oid = order["id"]

    # Unknown code -> 404 NOT_FOUND
    r0 = promo_client.post(f"/orders/{oid}/apply-promo", headers=headers_a, json={"code": "NOPE99"})
    assert r0.status_code == 404 and r0.json()["code"] == "NOT_FOUND"

    # Priority 1: Inactive -> 404 NOT_FOUND
    r1 = promo_client.post(
        f"/orders/{oid}/apply-promo", headers=headers_a, json={"code": f"INACT-{suffix}"}
    )
    assert r1.status_code == 404 and r1.json()["code"] == "NOT_FOUND"

    # Priority 2a & 2b: Past valid_to & before valid_from -> 422 PROMO_EXPIRED
    r2a = promo_client.post(
        f"/orders/{oid}/apply-promo", headers=headers_a, json={"code": f"EXP-{suffix}"}
    )
    assert r2a.status_code == 422 and r2a.json()["code"] == "PROMO_EXPIRED"

    r2b = promo_client.post(
        f"/orders/{oid}/apply-promo", headers=headers_a, json={"code": f"FUT-{suffix}"}
    )
    assert r2b.status_code == 422 and r2b.json()["code"] == "PROMO_EXPIRED"

    # Priority 3: Quota exhausted -> 422 PROMO_QUOTA_EXHAUSTED
    r3 = promo_client.post(
        f"/orders/{oid}/apply-promo", headers=headers_a, json={"code": f"EXH-{suffix}"}
    )
    assert r3.status_code == 422 and r3.json()["code"] == "PROMO_QUOTA_EXHAUSTED"

    # Priority 4 (Row 15): Subtotal 19,999 < min_spend 20,000 -> 422 PROMO_MIN_SPEND
    r4 = promo_client.post(
        f"/orders/{oid}/apply-promo", headers=headers_a, json={"code": f"MIN20K-{suffix}"}
    )
    assert r4.status_code == 422 and r4.json()["code"] == "PROMO_MIN_SPEND"


def test_promo_replacement_detach_zero_total_pay_and_atomic_quota_lifecycle(
    promo_client: TestClient,
) -> None:
    """Verify replacing promos leaves first quota untouched, consumes at PAID, and handles total=0."""
    ctx = _create_promo_test_context()
    cust_a_id = ctx["cust_a_id"]
    wal_a_id = ctx["wal_a_id"]
    prod_id = ctx["prod_25k_id"]
    headers_a = ctx["headers_a"]
    headers_b = ctx["headers_b"]
    headers_admin = ctx["headers_admin"]
    suffix = ctx["suffix"]
    now = clock.now()

    with SessionLocal() as db:
        topup_wallet_instant(db, user_id=cust_a_id, amount=100_000)

    p1 = promo_client.post(
        "/admin/promos",
        headers=headers_admin,
        json={
            "code": f"FIRST10-{suffix}",
            "discount_type": "PERCENT",
            "value": 1_000,  # 10% -> Rp2,500 on Rp25,000
            "min_spend": 10_000,
            "quota": 1,
            "valid_from": (now - timedelta(hours=1)).isoformat(),
            "valid_to": (now + timedelta(hours=1)).isoformat(),
        },
    ).json()

    p2 = promo_client.post(
        "/admin/promos",
        headers=headers_admin,
        json={
            "code": f"SECOND5K-{suffix}",
            "discount_type": "FIXED",
            "value": 5_000,  # Rp5,000
            "min_spend": 10_000,
            "quota": 2,
            "valid_from": (now - timedelta(hours=1)).isoformat(),
            "valid_to": (now + timedelta(hours=1)).isoformat(),
        },
    ).json()

    p_free = promo_client.post(
        "/admin/promos",
        headers=headers_admin,
        json={
            "code": f"FREE100-{suffix}",
            "discount_type": "PERCENT",
            "value": 10_000,  # 100% -> total = 0
            "min_spend": 10_000,
            "quota": 1,
            "valid_from": (now - timedelta(hours=1)).isoformat(),
            "valid_to": (now + timedelta(hours=1)).isoformat(),
        },
    ).json()

    order = promo_client.post(
        "/orders",
        headers=headers_a,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()
    oid = order["id"]

    # BR-07: Customer B cannot apply promo to Customer A's order (404 NOT_FOUND)
    other_apply = promo_client.post(
        f"/orders/{oid}/apply-promo",
        headers=headers_b,
        json={"code": p1["code"]},
    )
    assert other_apply.status_code == 404

    # Apply FIRST10 -> discount=2,500, total=22,500; quota `used` is STILL 0 before payment!
    a1 = promo_client.post(
        f"/orders/{oid}/apply-promo",
        headers=headers_a,
        json={"code": p1["code"]},
    ).json()
    assert a1["discount"] == 2_500 and a1["total"] == 22_500
    assert (
        promo_client.get(f"/admin/promos/{p1['id']}", headers=headers_admin).json()["used"]
        == 0
    )

    # Replace with SECOND5K -> discount=5,000, total=20,000; FIRST10 quota remains 0/1 available
    a2 = promo_client.post(
        f"/orders/{oid}/apply-promo",
        headers=headers_a,
        json={"code": p2["code"]},
    ).json()
    assert a2["promo_id"] == p2["id"]
    assert a2["discount"] == 5_000 and a2["total"] == 20_000

    # Detach promo -> discount=0, total=25,000, then re-apply SECOND5K
    detached = promo_client.delete(f"/orders/{oid}/promo", headers=headers_a).json()
    assert detached["promo_id"] is None and detached["discount"] == 0 and detached["total"] == 25_000

    promo_client.post(
        f"/orders/{oid}/apply-promo",
        headers=headers_a,
        json={"code": p2["code"]},
    )

    # Pay order -> SECOND5K `used` becomes 1, wallet debited Rp20,000 (balance 80,000)
    pay_res = promo_client.post(
        f"/orders/{oid}/pay",
        headers={**headers_a, "Idempotency-Key": f"idem-{uuid.uuid4().hex}"},
    )
    assert pay_res.status_code == 200
    assert pay_res.json()["wallet_balance"] == 80_000
    assert (
        promo_client.get(f"/admin/promos/{p2['id']}", headers=headers_admin).json()["used"]
        == 1
    )

    # Cannot apply or remove promo once order is PAID -> 409 INVALID_STATE_TRANSITION
    after_paid = promo_client.post(
        f"/orders/{oid}/apply-promo",
        headers=headers_a,
        json={"code": p1["code"]},
    )
    assert after_paid.status_code == 409
    assert after_paid.json()["code"] == "INVALID_STATE_TRANSITION"

    # Refund quota release helper returns `used` back from 1 -> 0
    with SessionLocal() as db:
        release_promo_on_refund_in_tx(db, promo_id=uuid.UUID(p2["id"]))
        db.commit()
    assert (
        promo_client.get(f"/admin/promos/{p2['id']}", headers=headers_admin).json()["used"]
        == 0
    )

    # 100% discount (`total == 0`) order settles cleanly without touching wallet or failing DB CHECKs
    free_order = promo_client.post(
        "/orders",
        headers=headers_a,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()
    promo_client.post(
        f"/orders/{free_order['id']}/apply-promo",
        headers=headers_a,
        json={"code": p_free["code"]},
    )
    free_pay = promo_client.post(
        f"/orders/{free_order['id']}/pay",
        headers={**headers_a, "Idempotency-Key": f"idem-{uuid.uuid4().hex}"},
    )
    assert free_pay.status_code == 200
    fp_body = free_pay.json()
    assert fp_body["order"]["status"] == "PAID"
    assert fp_body["amount"] == 0
    assert fp_body["attempt_id"] is None
    assert fp_body["wallet_balance"] == 80_000
    assert (
        promo_client.get(f"/admin/promos/{p_free['id']}", headers=headers_admin).json()["used"]
        == 1
    )

    with SessionLocal() as db:
        assert_wallet_invariant(db, wal_a_id)


def test_concurrent_last_promo_quota_race_protects_quota_and_loser_wallet(
    promo_client: TestClient,
) -> None:
    """Two parallel buyers paying orders sharing a `quota=1` promo: 1 PAID, 1 PROMO_QUOTA_EXHAUSTED."""
    ctx = _create_promo_test_context()
    cust_a_id = ctx["cust_a_id"]
    cust_b_id = ctx["cust_b_id"]
    wal_a_id = ctx["wal_a_id"]
    wal_b_id = ctx["wal_b_id"]
    prod_id = ctx["prod_25k_id"]
    headers_a = ctx["headers_a"]
    headers_b = ctx["headers_b"]
    headers_admin = ctx["headers_admin"]
    suffix = ctx["suffix"]
    now = clock.now()

    with SessionLocal() as db:
        topup_wallet_instant(db, user_id=cust_a_id, amount=50_000)
        topup_wallet_instant(db, user_id=cust_b_id, amount=50_000)

    flash_promo = promo_client.post(
        "/admin/promos",
        headers=headers_admin,
        json={
            "code": f"FLASH1-{suffix}",
            "discount_type": "FIXED",
            "value": 10_000,
            "min_spend": 20_000,
            "quota": 1,
            "valid_from": (now - timedelta(hours=1)).isoformat(),
            "valid_to": (now + timedelta(hours=1)).isoformat(),
        },
    ).json()

    # Both Customer A and Customer B apply FLASH1 while unpaid (`used == 0`, so both succeed!)
    ord_a = promo_client.post(
        "/orders",
        headers=headers_a,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()
    ord_b = promo_client.post(
        "/orders",
        headers=headers_b,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()

    assert (
        promo_client.post(
            f"/orders/{ord_a['id']}/apply-promo",
            headers=headers_a,
            json={"code": flash_promo["code"]},
        ).status_code
        == 200
    )
    assert (
        promo_client.post(
            f"/orders/{ord_b['id']}/apply-promo",
            headers=headers_b,
            json={"code": flash_promo["code"]},
        ).status_code
        == 200
    )

    barrier = threading.Barrier(2)
    targets = [
        (cust_a_id, uuid.UUID(ord_a["id"])),
        (cust_b_id, uuid.UUID(ord_b["id"])),
    ]

    def race_pay(pair: tuple[uuid.UUID, uuid.UUID]) -> str:
        uid, oid = pair
        with SessionLocal() as thread_db:
            user = thread_db.get(User, uid)
            assert user is not None
            barrier.wait(timeout=10)
            try:
                pay_order_with_wallet(
                    thread_db,
                    user,
                    oid,
                    idempotency_key=f"idem-{uuid.uuid4().hex}",
                )
                return "PAID"
            except AppError as exc:
                thread_db.rollback()
                return exc.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(race_pay, targets))

    assert sorted(outcomes) == ["PAID", "PROMO_QUOTA_EXHAUSTED"]

    # Verify promo `used == 1`, winner balance == Rp35,000, loser balance == Rp50,000 untouched!
    with SessionLocal() as db:
        assert_wallet_invariant(db, wal_a_id)
        assert_wallet_invariant(db, wal_b_id)
        prm = db.get(Promo, uuid.UUID(flash_promo["id"]))
        assert prm is not None and prm.used == 1

        wa = db.get(Wallet, wal_a_id)
        wb = db.get(Wallet, wal_b_id)
        assert wa is not None and wb is not None
        assert sorted([wa.balance, wb.balance]) == [35_000, 50_000]

        oa = db.get(Order, uuid.UUID(ord_a["id"]))
        ob = db.get(Order, uuid.UUID(ord_b["id"]))
        assert oa is not None and ob is not None
        assert sorted([oa.status.value, ob.status.value]) == ["PAID", "PENDING_PAYMENT"]


def test_admin_promo_crud_validations_audit_logs_and_seed_promos(
    promo_client: TestClient,
) -> None:
    """Verify /admin/promos RBAC, quota < used protection, audit_logs, and 5 seeded promos."""
    ctx = _create_promo_test_context()
    cust_a_id = ctx["cust_a_id"]
    prod_id = ctx["prod_25k_id"]
    headers_a = ctx["headers_a"]
    headers_cs = ctx["headers_cs"]
    headers_admin = ctx["headers_admin"]
    suffix = ctx["suffix"]
    now = clock.now()

    # CUSTOMER and CS are forbidden from /admin/promos -> 403 FORBIDDEN
    for non_admin in (headers_a, headers_cs):
        res = promo_client.get("/admin/promos", headers=non_admin)
        assert res.status_code == 403
        assert res.json()["code"] == "FORBIDDEN"

    # Invalid domain rules: bps > 10000, FIXED with max_discount, valid_to <= valid_from
    for bad_body in (
        {
            "code": f"BAD1-{suffix}",
            "discount_type": "PERCENT",
            "value": 10_001,
            "quota": 5,
            "valid_from": now.isoformat(),
            "valid_to": (now + timedelta(days=1)).isoformat(),
        },
        {
            "code": f"BAD2-{suffix}",
            "discount_type": "FIXED",
            "value": 5_000,
            "max_discount": 5_000,
            "quota": 5,
            "valid_from": now.isoformat(),
            "valid_to": (now + timedelta(days=1)).isoformat(),
        },
        {
            "code": f"BAD3-{suffix}",
            "discount_type": "PERCENT",
            "value": 500,
            "quota": 5,
            "valid_from": (now + timedelta(days=2)).isoformat(),
            "valid_to": (now + timedelta(days=1)).isoformat(),
        },
    ):
        bad_res = promo_client.post("/admin/promos", headers=headers_admin, json=bad_body)
        assert bad_res.status_code == 422
        assert bad_res.json()["code"] == "VALIDATION_ERROR"

    # Create valid promo, consume 1 quota via paid order, then try lowering quota to 0 -> 422!
    created = promo_client.post(
        "/admin/promos",
        headers=headers_admin,
        json={
            "code": f"  audit_prm-{suffix}  ",
            "discount_type": "FIXED",
            "value": 5_000,
            "min_spend": 10_000,
            "quota": 5,
            "valid_from": (now - timedelta(hours=1)).isoformat(),
            "valid_to": (now + timedelta(hours=1)).isoformat(),
        },
    ).json()
    pid = created["id"]
    assert created["code"] == f"AUDIT_PRM-{suffix}"

    # Duplicate code -> 409 CONFLICT
    dup = promo_client.post(
        "/admin/promos",
        headers=headers_admin,
        json={
            "code": created["code"],
            "discount_type": "FIXED",
            "value": 5_000,
            "quota": 5,
            "valid_from": (now - timedelta(hours=1)).isoformat(),
            "valid_to": (now + timedelta(hours=1)).isoformat(),
        },
    )
    assert dup.status_code == 409 and dup.json()["code"] == "CONFLICT"

    with SessionLocal() as db:
        topup_wallet_instant(db, user_id=cust_a_id, amount=50_000)

    ord_1 = promo_client.post(
        "/orders",
        headers=headers_a,
        json={"items": [{"product_id": str(prod_id), "qty": 1}]},
    ).json()
    promo_client.post(
        f"/orders/{ord_1['id']}/apply-promo",
        headers=headers_a,
        json={"code": created["code"]},
    )
    promo_client.post(
        f"/orders/{ord_1['id']}/pay",
        headers={**headers_a, "Idempotency-Key": f"idem-{uuid.uuid4().hex}"},
    )

    # Lowering quota below `used == 1` -> 422 VALIDATION_ERROR
    low_quota = promo_client.put(
        f"/admin/promos/{pid}",
        headers=headers_admin,
        json={
            "code": created["code"],
            "discount_type": "FIXED",
            "value": 5_000,
            "min_spend": 10_000,
            "quota": 0,
            "valid_from": (now - timedelta(hours=1)).isoformat(),
            "valid_to": (now + timedelta(hours=1)).isoformat(),
        },
    )
    assert low_quota.status_code == 422
    assert low_quota.json()["code"] == "VALIDATION_ERROR"

    # Valid update + soft delete -> verify PROMO_CREATE, PROMO_UPDATE, PROMO_DELETE in audit_logs
    upd_ok = promo_client.put(
        f"/admin/promos/{pid}",
        headers=headers_admin,
        json={
            "code": created["code"],
            "discount_type": "FIXED",
            "value": 6_000,
            "min_spend": 10_000,
            "quota": 10,
            "valid_from": (now - timedelta(hours=1)).isoformat(),
            "valid_to": (now + timedelta(hours=1)).isoformat(),
            "active": True,
        },
    )
    assert upd_ok.status_code == 200 and upd_ok.json()["value"] == 6_000

    del_ok = promo_client.delete(f"/admin/promos/{pid}", headers=headers_admin)
    assert del_ok.status_code == 200 and del_ok.json()["active"] is False

    with SessionLocal() as db:
        actions = list(
            db.scalars(
                select(AuditLog.action)
                .where(
                    AuditLog.entity_type == "PROMO",
                    AuditLog.entity_id == pid,
                )
                .order_by(AuditLog.created_at.asc())
            ).all()
        )
        assert actions == ["PROMO_CREATE", "PROMO_UPDATE", "PROMO_DELETE"]

        # Verify idempotent 5 standard promos seed
        assert len(SEED_PROMOS) == 5
        seeded_1 = seed_promos(db)
        seeded_2 = seed_promos(db)
        assert len(seeded_1) == 5 and len(seeded_2) == 5
