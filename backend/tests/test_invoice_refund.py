"""Phase 8 tests for sequential monthly invoices, XSS-safe HTML, and the refund matrix."""

from collections.abc import Generator
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import uuid

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select

from app.core.clock import clock
from app.core.config import get_settings
from app.core.database import SessionLocal, engine
from app.core.payment_mode import payment_gateway_state
from app.core.security import create_access_token, hash_password
from app.main import create_app
from app.models.billing import AuditLog, Invoice
from app.models.catalog import Product, Promo
from app.models.enums import (
    DiscountType,
    LedgerRefType,
    LedgerType,
    PaymentAttemptStatus,
    ProductCategory,
    RefundDestination,
    RefundStatus,
    UserRole,
    UserStatus,
)
from app.models.payment import PaymentAttempt
from app.models.user import User
from app.models.wallet import Wallet, WalletLedger
from app.services.payment_service import compute_webhook_signature
from app.services.refund_service import approve_refund
from app.services.wallet_service import assert_wallet_invariant, topup_wallet_instant


@pytest.fixture(scope="module", autouse=True)
def ensure_migrated_schema() -> Generator[None, None, None]:
    """Ensure PostgreSQL schema is migrated to head before Phase 8 tests."""
    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    engine.dispose()
    command.upgrade(cfg, "head")
    yield


@pytest.fixture(autouse=True)
def reset_runtime_hooks() -> Generator[None, None, None]:
    """Reset virtual clock and fake gateway mode before and after every test."""
    clock.reset()
    payment_gateway_state.reset()
    yield
    clock.reset()
    payment_gateway_state.reset()


@pytest.fixture
def billing_client() -> Generator[TestClient, None, None]:
    """Provide FastAPI TestClient for invoice and refund tests."""
    get_settings.cache_clear()
    with TestClient(create_app()) as test_client:
        yield test_client
    get_settings.cache_clear()


def _create_billing_actors(
    *,
    customer_full_name: str = "Budi Pelanggan",
    initial_topup: int = 2_000_000,
) -> dict[str, object]:
    """Seed isolated CUSTOMER_A, CUSTOMER_B, CS_1, CS_2, ADMIN_1, ADMIN_2, products, and promos."""
    suffix = uuid.uuid4().hex[:8].upper()
    now = clock.now()

    with SessionLocal() as db:
        cust_a = User(
            email=f"custa.{suffix.lower()}@nusabill.test",
            password_hash=hash_password("Password123"),
            full_name=customer_full_name,
            role=UserRole.CUSTOMER,
            status=UserStatus.ACTIVE,
        )
        cust_b = User(
            email=f"custb.{suffix.lower()}@nusabill.test",
            password_hash=hash_password("Password123"),
            full_name="Siti Pelanggan Lain",
            role=UserRole.CUSTOMER,
            status=UserStatus.ACTIVE,
        )
        cs_1 = User(
            email=f"cs1.{suffix.lower()}@nusabill.test",
            password_hash=hash_password("Password123"),
            full_name="CS Satu",
            role=UserRole.CS,
            status=UserStatus.ACTIVE,
        )
        cs_2 = User(
            email=f"cs2.{suffix.lower()}@nusabill.test",
            password_hash=hash_password("Password123"),
            full_name="CS Dua",
            role=UserRole.CS,
            status=UserStatus.ACTIVE,
        )
        admin_1 = User(
            email=f"admin1.{suffix.lower()}@nusabill.test",
            password_hash=hash_password("Password123"),
            full_name="Admin Satu",
            role=UserRole.ADMIN,
            status=UserStatus.ACTIVE,
        )
        admin_2 = User(
            email=f"admin2.{suffix.lower()}@nusabill.test",
            password_hash=hash_password("Password123"),
            full_name="Admin Dua",
            role=UserRole.ADMIN,
            status=UserStatus.ACTIVE,
        )
        db.add_all([cust_a, cust_b, cs_1, cs_2, admin_1, admin_2])
        db.flush()

        wallet_a = Wallet(user_id=cust_a.id, balance=0)
        wallet_b = Wallet(user_id=cust_b.id, balance=0)

        prod_100k = Product(
            sku=f"INV-100K-{suffix}",
            name="Paket Data 100K",
            category=ProductCategory.DATA,
            price=100_000,
            validity_days=30,
            active=True,
        )
        prod_500k = Product(
            sku=f"INV-500K-{suffix}",
            name="Voucher Belanja 500K",
            category=ProductCategory.VOUCHER,
            price=500_000,
            validity_days=365,
            active=True,
        )
        prod_500001 = Product(
            sku=f"INV-500001-{suffix}",
            name="Voucher Premium 500001",
            category=ProductCategory.VOUCHER,
            price=500_001,
            validity_days=365,
            active=True,
        )
        promo_15k = Promo(
            code=f"DISC15K-{suffix}",
            discount_type=DiscountType.FIXED,
            value=15_000,
            max_discount=None,
            min_spend=50_000,
            quota=2,
            used=0,
            valid_from=now - timedelta(days=1),
            valid_to=now + timedelta(days=30),
            active=True,
        )
        promo_free = Promo(
            code=f"FREE100-{suffix}",
            discount_type=DiscountType.PERCENT,
            value=10_000,
            max_discount=None,
            min_spend=0,
            quota=5,
            used=0,
            valid_from=now - timedelta(days=1),
            valid_to=now + timedelta(days=30),
            active=True,
        )
        db.add_all(
            [
                wallet_a,
                wallet_b,
                prod_100k,
                prod_500k,
                prod_500001,
                promo_15k,
                promo_free,
            ]
        )
        db.commit()

        if initial_topup > 0:
            topup_wallet_instant(db, user_id=cust_a.id, amount=initial_topup)

        def _hdr(u: User) -> dict[str, str]:
            tok, _ = create_access_token(u.id, u.role)
            return {"Authorization": f"Bearer {tok}"}

        return {
            "cust_a_id": cust_a.id,
            "cust_b_id": cust_b.id,
            "cs_1_id": cs_1.id,
            "cs_2_id": cs_2.id,
            "admin_1_id": admin_1.id,
            "admin_2_id": admin_2.id,
            "wallet_a_id": wallet_a.id,
            "prod_100k_id": prod_100k.id,
            "prod_100k_sku": prod_100k.sku,
            "prod_500k_id": prod_500k.id,
            "prod_500001_id": prod_500001.id,
            "promo_15k_id": promo_15k.id,
            "promo_15k_code": promo_15k.code,
            "promo_free_code": promo_free.code,
            "cust_a_headers": _hdr(cust_a),
            "cust_b_headers": _hdr(cust_b),
            "cs_1_headers": _hdr(cs_1),
            "cs_2_headers": _hdr(cs_2),
            "admin_1_headers": _hdr(admin_1),
            "admin_2_headers": _hdr(admin_2),
            "test_headers": {"X-Test-Secret": get_settings().test_secret},
        }


def _create_and_pay_order(
    client: TestClient,
    *,
    headers: dict[str, str],
    product_id: uuid.UUID,
    qty: int = 1,
    promo_code: str | None = None,
) -> dict[str, object]:
    """Helper to create an order, optionally apply a promo, and pay it to PAID."""
    create_resp = client.post(
        "/orders",
        headers=headers,
        json={"items": [{"product_id": str(product_id), "qty": qty}]},
    )
    assert create_resp.status_code == 201
    order_id = create_resp.json()["id"]

    if promo_code is not None:
        promo_resp = client.post(
            f"/orders/{order_id}/apply-promo",
            headers=headers,
            json={"code": promo_code},
        )
        assert promo_resp.status_code == 200

    pay_resp = client.post(
        f"/orders/{order_id}/pay",
        headers={**headers, "Idempotency-Key": f"pay-{uuid.uuid4()}"},
    )
    assert pay_resp.status_code == 200
    assert pay_resp.json()["order"]["status"] == "PAID"
    return pay_resp.json()


def _fresh_auth_headers(user_id: uuid.UUID, role: UserRole) -> dict[str, str]:
    """Mint a fresh 15-minute access token aligned with the current virtual clock."""
    tok, _ = create_access_token(user_id, role)
    return {"Authorization": f"Bearer {tok}"}


def _pick_unused_future_year() -> int:
    """Select an unused year >= 2100 so sequential 000001 tests stay repeatable across runs."""
    with SessionLocal() as db:
        existing_numbers = list(
            db.scalars(select(Invoice.number).where(Invoice.number >= "NB-210000-")).all()
        )
    used_years = {
        int(num[3:7])
        for num in existing_numbers
        if len(num) >= 16 and num[3:7].isdigit()
    }
    year = 2100
    while year in used_years:
        year += 1
    return year


def test_invoice_auto_generated_sequentially_per_month_and_across_all_paid_paths(
    billing_client: TestClient,
) -> None:
    """Verify NB-YYYYMM-000001 sequential numbering, month rollover, delayed callback, and total=0."""
    test_year = _pick_unused_future_year()
    target_month = datetime(test_year, 5, 10, 8, 0, 0, tzinfo=timezone.utc)
    offset = int((target_month - datetime.now(timezone.utc)).total_seconds())
    clock.set_offset(offset)

    ctx = _create_billing_actors()
    cust_a_id = ctx["cust_a_id"]
    assert isinstance(cust_a_id, uuid.UUID)
    cust_headers = _fresh_auth_headers(cust_a_id, UserRole.CUSTOMER)

    # 1. Standard wallet payment -> NB-<YEAR>05-000001
    paid_1 = _create_and_pay_order(
        billing_client,
        headers=cust_headers,
        product_id=ctx["prod_100k_id"],  # type: ignore[arg-type]
    )
    order_1_id = uuid.UUID(paid_1["order"]["id"])  # type: ignore[index]

    # 2. 100%-discount (total == 0) payment -> NB-<YEAR>05-000002
    paid_2 = _create_and_pay_order(
        billing_client,
        headers=cust_headers,
        product_id=ctx["prod_100k_id"],  # type: ignore[arg-type]
        promo_code=str(ctx["promo_free_code"]),
    )
    order_2_id = uuid.UUID(paid_2["order"]["id"])  # type: ignore[index]

    # 3. Delayed-callback payment -> NB-<YEAR>05-000003
    mode_resp = billing_client.post(
        "/test/payment-mode",
        headers=ctx["test_headers"],  # type: ignore[arg-type]
        json={"mode": "delayed-callback"},
    )
    assert mode_resp.status_code == 200

    order_3_resp = billing_client.post(
        "/orders",
        headers=cust_headers,
        json={"items": [{"product_id": str(ctx["prod_100k_id"]), "qty": 1}]},
    )
    assert order_3_resp.status_code == 201
    order_3_id = uuid.UUID(order_3_resp.json()["id"])

    pending_pay = billing_client.post(
        f"/orders/{order_3_id}/pay",
        headers={**cust_headers, "Idempotency-Key": f"async-{uuid.uuid4()}"},
    )
    assert pending_pay.status_code == 200
    assert pending_pay.json()["attempt_status"] == "PENDING"
    attempt_3_id = pending_pay.json()["attempt_id"]

    # While still PENDING_PAYMENT, invoice MUST NOT exist yet (404)
    unpaid_inv = billing_client.get(
        f"/orders/{order_3_id}/invoice",
        headers=cust_headers,
    )
    assert unpaid_inv.status_code == 404
    assert unpaid_inv.json()["code"] == "NOT_FOUND"

    cb_payload = {
        "provider_event_id": f"evt-inv-{uuid.uuid4().hex}",
        "attempt_id": attempt_3_id,
        "event_type": "payment.paid",
        "status": "PAID",
        "amount": 100_000,
    }
    raw_bytes = json.dumps(cb_payload, separators=(",", ":")).encode("utf-8")
    sig = compute_webhook_signature(raw_bytes)
    cb_resp = billing_client.post(
        "/payments/callback",
        content=raw_bytes,
        headers={
            "Content-Type": "application/json",
            "X-Webhook-Signature": sig,
        },
    )
    assert cb_resp.status_code == 200
    assert cb_resp.json()["order_status"] == "PAID"

    # 4. Advance clock to next month (June <YEAR>) -> sequence resets to NB-<YEAR>06-000001
    payment_gateway_state.reset()
    clock.advance(int(timedelta(days=30).total_seconds()))
    june_headers = _fresh_auth_headers(cust_a_id, UserRole.CUSTOMER)
    paid_4 = _create_and_pay_order(
        billing_client,
        headers=june_headers,
        product_id=ctx["prod_100k_id"],  # type: ignore[arg-type]
    )
    order_4_id = uuid.UUID(paid_4["order"]["id"])  # type: ignore[index]

    with SessionLocal() as db:
        inv_1 = db.scalar(select(Invoice).where(Invoice.order_id == order_1_id))
        inv_2 = db.scalar(select(Invoice).where(Invoice.order_id == order_2_id))
        inv_3 = db.scalar(select(Invoice).where(Invoice.order_id == order_3_id))
        inv_4 = db.scalar(select(Invoice).where(Invoice.order_id == order_4_id))

        assert inv_1 is not None and inv_1.number == f"NB-{test_year}05-000001"
        assert inv_2 is not None and inv_2.number == f"NB-{test_year}05-000002"
        assert inv_3 is not None and inv_3.number == f"NB-{test_year}05-000003"
        assert inv_4 is not None and inv_4.number == f"NB-{test_year}06-000001"


def test_invoice_html_rendering_xss_escaping_and_br07_isolation(
    billing_client: TestClient,
) -> None:
    """Verify printable HTML output, XSS escaping, nosniff header, and BR-07 404 isolation."""
    ctx = _create_billing_actors(
        customer_full_name='<script>alert("xss")</script> & Co'
    )
    cust_a_headers = ctx["cust_a_headers"]
    cust_b_headers = ctx["cust_b_headers"]
    cs_headers = ctx["cs_1_headers"]
    assert isinstance(cust_a_headers, dict)
    assert isinstance(cust_b_headers, dict)
    assert isinstance(cs_headers, dict)

    paid = _create_and_pay_order(
        billing_client,
        headers=cust_a_headers,
        product_id=ctx["prod_100k_id"],  # type: ignore[arg-type]
        promo_code=str(ctx["promo_15k_code"]),
    )
    order_id = paid["order"]["id"]  # type: ignore[index]

    # Owner gets 200 HTML with escaped strings and deterministic data-testids
    html_resp = billing_client.get(
        f"/orders/{order_id}/invoice",
        headers=cust_a_headers,
    )
    assert html_resp.status_code == 200
    assert "text/html" in html_resp.headers["content-type"]
    assert html_resp.headers.get("x-content-type-options") == "nosniff"

    body = html_resp.text
    assert re.search(r"NB-\d{6}-\d{6}", body) is not None
    assert 'data-testid="invoice-print-button"' in body
    assert 'data-testid="invoice-total-amount" data-amount="85000"' in body
    assert f'data-testid="invoice-row-{ctx["prod_100k_sku"]}"' in body
    assert "<script>alert(" not in body
    assert "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; Co" in body

    # Another customer gets 404 NOT_FOUND (BR-07), while CS gets 200 OK
    other_resp = billing_client.get(
        f"/orders/{order_id}/invoice",
        headers=cust_b_headers,
    )
    assert other_resp.status_code == 404
    assert other_resp.json()["code"] == "NOT_FOUND"

    cs_resp = billing_client.get(
        f"/orders/{order_id}/invoice",
        headers=cs_headers,
    )
    assert cs_resp.status_code == 200


def test_refund_request_states_window_boundary_and_zero_total_guard(
    billing_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify allowed/forbidden order states, exact 7-day inclusive boundary, and Rp0 order guard."""
    ctx = _create_billing_actors()
    cust_a_id = ctx["cust_a_id"]
    assert isinstance(cust_a_id, uuid.UUID)
    cust_a_headers = ctx["cust_a_headers"]
    cust_b_headers = ctx["cust_b_headers"]
    cs_headers = ctx["cs_1_headers"]
    assert isinstance(cust_a_headers, dict)
    assert isinstance(cust_b_headers, dict)
    assert isinstance(cs_headers, dict)

    # 1. Unpaid DRAFT and PENDING_PAYMENT orders -> 409 INVALID_STATE_TRANSITION
    draft_resp = billing_client.post(
        "/orders",
        headers=cust_a_headers,
        json={
            "items": [{"product_id": str(ctx["prod_100k_id"]), "qty": 1}],
            "as_draft": True,
        },
    )
    draft_id = draft_resp.json()["id"]
    r_draft = billing_client.post(
        f"/orders/{draft_id}/refund",
        headers=cust_a_headers,
        json={"reason": "Salah pilih"},
    )
    assert r_draft.status_code == 409
    assert r_draft.json()["code"] == "INVALID_STATE_TRANSITION"

    # 2. PROCESSING order -> 409 INVALID_STATE_TRANSITION; once COMPLETED -> 201 Created!
    paid_proc = _create_and_pay_order(
        billing_client,
        headers=cust_a_headers,
        product_id=ctx["prod_100k_id"],  # type: ignore[arg-type]
    )
    proc_order_id = paid_proc["order"]["id"]  # type: ignore[index]

    to_proc = billing_client.post(
        f"/orders/{proc_order_id}/status",
        headers=cs_headers,
        json={"status": "PROCESSING"},
    )
    assert to_proc.status_code == 200

    r_proc = billing_client.post(
        f"/orders/{proc_order_id}/refund",
        headers=cust_a_headers,
        json={"reason": "Produk belum masuk"},
    )
    assert r_proc.status_code == 409
    assert r_proc.json()["code"] == "INVALID_STATE_TRANSITION"

    to_comp = billing_client.post(
        f"/orders/{proc_order_id}/status",
        headers=cs_headers,
        json={"status": "COMPLETED"},
    )
    assert to_comp.status_code == 200

    # Blank reason -> 422 VALIDATION_ERROR
    r_blank = billing_client.post(
        f"/orders/{proc_order_id}/refund",
        headers=cust_a_headers,
        json={"reason": "   "},
    )
    assert r_blank.status_code == 422
    assert r_blank.json()["code"] == "VALIDATION_ERROR"

    # BR-07: Another customer cannot request refund on Customer A's order (404)
    r_other = billing_client.post(
        f"/orders/{proc_order_id}/refund",
        headers=cust_b_headers,
        json={"reason": "Bajak order"},
    )
    assert r_other.status_code == 404
    assert r_other.json()["code"] == "NOT_FOUND"

    # Exact 7 days 0.000000 seconds boundary -> ALLOWED (201 Created)
    proc_paid_at = datetime.fromisoformat(paid_proc["order"]["paid_at"])  # type: ignore[index]
    exact_7d_ts = proc_paid_at + timedelta(days=7)
    monkeypatch.setattr(clock, "now", lambda: exact_7d_ts)
    day7_headers = _fresh_auth_headers(cust_a_id, UserRole.CUSTOMER)

    r_exact_7d = billing_client.post(
        f"/orders/{proc_order_id}/refund",
        headers=day7_headers,
        json={"reason": "Tepat batas 7 hari"},
    )
    assert r_exact_7d.status_code == 201
    assert r_exact_7d.json()["status"] == "REQUESTED"
    assert r_exact_7d.json()["amount"] == 100_000
    assert r_exact_7d.json()["refund_destination"] == RefundDestination.WALLET.value

    # Duplicate active refund request -> 409 REFUND_ALREADY_EXISTS
    r_dup = billing_client.post(
        f"/orders/{proc_order_id}/refund",
        headers=day7_headers,
        json={"reason": "Ajukan kedua kali"},
    )
    assert r_dup.status_code == 409
    assert r_dup.json()["code"] == "REFUND_ALREADY_EXISTS"

    # 3. 7 days + 1 second after paid_at -> 422 REFUND_WINDOW_EXPIRED
    monkeypatch.undo()
    fresh_headers = _fresh_auth_headers(cust_a_id, UserRole.CUSTOMER)
    paid_late = _create_and_pay_order(
        billing_client,
        headers=fresh_headers,
        product_id=ctx["prod_100k_id"],  # type: ignore[arg-type]
    )
    late_order_id = paid_late["order"]["id"]  # type: ignore[index]
    late_paid_at = datetime.fromisoformat(paid_late["order"]["paid_at"])  # type: ignore[index]
    monkeypatch.setattr(clock, "now", lambda: late_paid_at + timedelta(days=7, seconds=1))
    late_headers = _fresh_auth_headers(cust_a_id, UserRole.CUSTOMER)

    r_late = billing_client.post(
        f"/orders/{late_order_id}/refund",
        headers=late_headers,
        json={"reason": "Lewat 1 detik dari 7 hari"},
    )
    assert r_late.status_code == 422
    assert r_late.json()["code"] == "REFUND_WINDOW_EXPIRED"
    monkeypatch.undo()

    # 4. 100%-discount (orders.total == 0) -> 422 VALIDATION_ERROR (clean, no 500 DB crash)
    paid_zero = _create_and_pay_order(
        billing_client,
        headers=fresh_headers,
        product_id=ctx["prod_100k_id"],  # type: ignore[arg-type]
        promo_code=str(ctx["promo_free_code"]),
    )
    zero_order_id = paid_zero["order"]["id"]  # type: ignore[index]
    r_zero = billing_client.post(
        f"/orders/{zero_order_id}/refund",
        headers=fresh_headers,
        json={"reason": "Refund order gratis"},
    )
    assert r_zero.status_code == 422
    assert r_zero.json()["code"] == "VALIDATION_ERROR"


def test_refund_approval_wallet_ledger_promo_restore_audit_and_attempt_preservation(
    billing_client: TestClient,
) -> None:
    """Verify approve credits exact order.total, restores promo quota, logs audit, and keeps attempt PAID."""
    ctx = _create_billing_actors(initial_topup=300_000)
    cust_headers = ctx["cust_a_headers"]
    cs_headers = ctx["cs_1_headers"]
    assert isinstance(cust_headers, dict)
    assert isinstance(cs_headers, dict)

    # Order Rp100.000 - Promo Rp15.000 = Total Rp85.000 (wallet becomes 300.000 - 85.000 = 215.000)
    paid = _create_and_pay_order(
        billing_client,
        headers=cust_headers,
        product_id=ctx["prod_100k_id"],  # type: ignore[arg-type]
        promo_code=str(ctx["promo_15k_code"]),
    )
    order_id = uuid.UUID(paid["order"]["id"])  # type: ignore[index]
    attempt_id = uuid.UUID(paid["attempt_id"])  # type: ignore[arg-type]
    assert paid["wallet_balance"] == 215_000

    with SessionLocal() as db:
        promo_before = db.get(Promo, ctx["promo_15k_id"])
        assert promo_before is not None and promo_before.used == 1

    req_resp = billing_client.post(
        f"/orders/{order_id}/refund",
        headers=cust_headers,
        json={"reason": "Kuota tidak masuk ke nomor tujuan"},
    )
    assert req_resp.status_code == 201
    refund_id = uuid.UUID(req_resp.json()["id"])
    assert req_resp.json()["amount"] == 85_000

    # CUSTOMER cannot approve or reject (403 FORBIDDEN)
    cust_approve = billing_client.post(
        f"/refunds/{refund_id}/approve",
        headers=cust_headers,
    )
    assert cust_approve.status_code == 403
    assert cust_approve.json()["code"] == "FORBIDDEN"

    # CS approves Rp85.000 refund
    app_resp = billing_client.post(
        f"/refunds/{refund_id}/approve",
        headers=cs_headers,
        json={"reason": "Terverifikasi gagal kirim operator"},
    )
    assert app_resp.status_code == 200
    body = app_resp.json()
    assert body["status"] == RefundStatus.APPROVED.value
    assert body["decided_by"] == str(ctx["cs_1_id"])
    assert body["decision_reason"] == "Terverifikasi gagal kirim operator"

    # Order is now REFUNDED (terminal: re-requesting refund returns 409 INVALID_STATE_TRANSITION)
    ord_resp = billing_client.get(f"/orders/{order_id}", headers=cust_headers)
    assert ord_resp.status_code == 200
    assert ord_resp.json()["status"] == "REFUNDED"

    re_req = billing_client.post(
        f"/orders/{order_id}/refund",
        headers=cust_headers,
        json={"reason": "Minta refund lagi"},
    )
    assert re_req.status_code == 409
    assert re_req.json()["code"] == "INVALID_STATE_TRANSITION"

    # Verify wallet balance restored to 300.000, ledger entry REFUND (+85.000), promo.used == 0,
    # original payment_attempt still PAID, wallet invariant intact, and AuditLog recorded!
    with SessionLocal() as db:
        wallet = db.get(Wallet, ctx["wallet_a_id"])
        assert wallet is not None and wallet.balance == 300_000
        assert_wallet_invariant(db, wallet.id)

        ledger_entry = db.scalar(
            select(WalletLedger).where(
                WalletLedger.wallet_id == wallet.id,
                WalletLedger.type == LedgerType.REFUND,
                WalletLedger.ref_type == LedgerRefType.REFUND,
                WalletLedger.ref_id == refund_id,
            )
        )
        assert ledger_entry is not None and ledger_entry.amount == 85_000

        promo_after = db.get(Promo, ctx["promo_15k_id"])
        assert promo_after is not None and promo_after.used == 0

        attempt = db.get(PaymentAttempt, attempt_id)
        assert attempt is not None and attempt.status == PaymentAttemptStatus.PAID

        audit = db.scalar(
            select(AuditLog).where(
                AuditLog.entity_type == "REFUND",
                AuditLog.entity_id == str(refund_id),
                AuditLog.action == "REFUND_APPROVE",
            )
        )
        assert audit is not None
        assert audit.actor_id == ctx["cs_1_id"]
        assert audit.before_payload is not None
        assert audit.before_payload["status"] == "REQUESTED"
        assert audit.after_payload is not None
        assert audit.after_payload["status"] == "APPROVED"


def test_cs_500k_approval_limit_boundary_and_cs_reject_above_500k(
    billing_client: TestClient,
) -> None:
    """Verify BR-06: CS approves Rp500.000, blocked on Rp500.001 (ADMIN approves), and CS can REJECT > Rp500.000."""
    ctx = _create_billing_actors(initial_topup=3_000_000)
    cust_headers = ctx["cust_a_headers"]
    cs_headers = ctx["cs_1_headers"]
    admin_headers = ctx["admin_1_headers"]
    assert isinstance(cust_headers, dict)
    assert isinstance(cs_headers, dict)
    assert isinstance(admin_headers, dict)

    # Case A: Exact Rp500.000 -> CS CAN approve
    paid_500k = _create_and_pay_order(
        billing_client,
        headers=cust_headers,
        product_id=ctx["prod_500k_id"],  # type: ignore[arg-type]
    )
    req_500k = billing_client.post(
        f"/orders/{paid_500k['order']['id']}/refund",  # type: ignore[index]
        headers=cust_headers,
        json={"reason": "Batas tepat Rp500.000"},
    )
    assert req_500k.status_code == 201
    cs_ok = billing_client.post(
        f"/refunds/{req_500k.json()['id']}/approve",
        headers=cs_headers,
    )
    assert cs_ok.status_code == 200
    assert cs_ok.json()["status"] == "APPROVED"

    # Case B: Rp500.001 -> CS blocked 403 REFUND_LIMIT_EXCEEDED; ADMIN approves 200 OK
    paid_500001 = _create_and_pay_order(
        billing_client,
        headers=cust_headers,
        product_id=ctx["prod_500001_id"],  # type: ignore[arg-type]
    )
    req_500001 = billing_client.post(
        f"/orders/{paid_500001['order']['id']}/refund",  # type: ignore[index]
        headers=cust_headers,
        json={"reason": "Lewat Rp1 dari batas CS"},
    )
    assert req_500001.status_code == 201
    ref_500001_id = req_500001.json()["id"]

    cs_blocked = billing_client.post(
        f"/refunds/{ref_500001_id}/approve",
        headers=cs_headers,
    )
    assert cs_blocked.status_code == 403
    assert cs_blocked.json()["code"] == "REFUND_LIMIT_EXCEEDED"
    assert cs_blocked.json()["details"]["cs_limit"] == 500_000

    admin_ok = billing_client.post(
        f"/refunds/{ref_500001_id}/approve",
        headers=admin_headers,
    )
    assert admin_ok.status_code == 200
    assert admin_ok.json()["status"] == "APPROVED"

    # Case C: Rp500.001 -> CS CAN reject with mandatory reason; REFUND_REJECTED is terminal (ADR-004)
    paid_reject = _create_and_pay_order(
        billing_client,
        headers=cust_headers,
        product_id=ctx["prod_500001_id"],  # type: ignore[arg-type]
    )
    rej_order_id = paid_reject["order"]["id"]  # type: ignore[index]
    req_reject = billing_client.post(
        f"/orders/{rej_order_id}/refund",
        headers=cust_headers,
        json={"reason": "Kode voucher sudah dipakai"},
    )
    assert req_reject.status_code == 201
    rej_refund_id = req_reject.json()["id"]

    # Reject without reason -> 422 VALIDATION_ERROR
    bad_rej = billing_client.post(
        f"/refunds/{rej_refund_id}/reject",
        headers=cs_headers,
        json={"reason": ""},
    )
    assert bad_rej.status_code == 422
    assert bad_rej.json()["code"] == "VALIDATION_ERROR"

    cs_rej = billing_client.post(
        f"/refunds/{rej_refund_id}/reject",
        headers=cs_headers,
        json={"reason": "Bukti log menunjukkan kode voucher sudah diredeem"},
    )
    assert cs_rej.status_code == 200
    assert cs_rej.json()["status"] == "REJECTED"

    # Terminal state check: cannot approve after rejected, cannot submit a new refund on the order
    late_approve = billing_client.post(
        f"/refunds/{rej_refund_id}/approve",
        headers=admin_headers,
    )
    assert late_approve.status_code == 409
    assert late_approve.json()["code"] == "INVALID_STATE_TRANSITION"

    new_refund_after_reject = billing_client.post(
        f"/orders/{rej_order_id}/refund",
        headers=cust_headers,
        json={"reason": "Coba ajukan ulang setelah ditolak"},
    )
    assert new_refund_after_reject.status_code == 409
    assert new_refund_after_reject.json()["code"] == "INVALID_STATE_TRANSITION"

    with SessionLocal() as db:
        rej_audit = db.scalar(
            select(AuditLog).where(
                AuditLog.entity_type == "REFUND",
                AuditLog.entity_id == rej_refund_id,
                AuditLog.action == "REFUND_REJECT",
            )
        )
        assert rej_audit is not None
        assert rej_audit.actor_id == ctx["cs_1_id"]


def test_segregation_of_duties_br23_and_listing_rbac(
    billing_client: TestClient,
) -> None:
    """Verify BR-23 (requester != decider for CS & ADMIN) and GET /refunds isolation."""
    ctx = _create_billing_actors()
    cust_a_headers = ctx["cust_a_headers"]
    cust_b_headers = ctx["cust_b_headers"]
    cs_1_headers = ctx["cs_1_headers"]
    cs_2_headers = ctx["cs_2_headers"]
    admin_1_headers = ctx["admin_1_headers"]
    admin_2_headers = ctx["admin_2_headers"]
    assert isinstance(cust_a_headers, dict)
    assert isinstance(cust_b_headers, dict)
    assert isinstance(cs_1_headers, dict)
    assert isinstance(cs_2_headers, dict)
    assert isinstance(admin_1_headers, dict)
    assert isinstance(admin_2_headers, dict)

    # CS_1 requests refund on behalf of Customer A -> CS_1 cannot approve OR reject; CS_2 can approve
    paid_cs = _create_and_pay_order(
        billing_client,
        headers=cust_a_headers,
        product_id=ctx["prod_100k_id"],  # type: ignore[arg-type]
    )
    cs_req = billing_client.post(
        f"/orders/{paid_cs['order']['id']}/refund",  # type: ignore[index]
        headers=cs_1_headers,
        json={"reason": "Diajukan oleh CS 1 atas laporan telepon pelanggan"},
    )
    assert cs_req.status_code == 201
    cs_ref_id = cs_req.json()["id"]
    assert cs_req.json()["user_id"] == str(ctx["cust_a_id"])
    assert cs_req.json()["requested_by"] == str(ctx["cs_1_id"])

    self_app = billing_client.post(
        f"/refunds/{cs_ref_id}/approve",
        headers=cs_1_headers,
    )
    assert self_app.status_code == 403
    assert self_app.json()["code"] == "FORBIDDEN"

    self_rej = billing_client.post(
        f"/refunds/{cs_ref_id}/reject",
        headers=cs_1_headers,
        json={"reason": "Tolak sendiri"},
    )
    assert self_rej.status_code == 403
    assert self_rej.json()["code"] == "FORBIDDEN"

    peer_cs_app = billing_client.post(
        f"/refunds/{cs_ref_id}/approve",
        headers=cs_2_headers,
    )
    assert peer_cs_app.status_code == 200

    # ADMIN_1 requests refund on behalf of Customer A -> ADMIN_1 cannot self-approve; ADMIN_2 can
    paid_adm = _create_and_pay_order(
        billing_client,
        headers=cust_a_headers,
        product_id=ctx["prod_100k_id"],  # type: ignore[arg-type]
    )
    adm_req = billing_client.post(
        f"/orders/{paid_adm['order']['id']}/refund",  # type: ignore[index]
        headers=admin_1_headers,
        json={"reason": "Tiket eskalasi oleh Admin 1"},
    )
    assert adm_req.status_code == 201
    adm_ref_id = adm_req.json()["id"]

    adm_self = billing_client.post(
        f"/refunds/{adm_ref_id}/approve",
        headers=admin_1_headers,
    )
    assert adm_self.status_code == 403
    assert adm_self.json()["code"] == "FORBIDDEN"

    adm_peer = billing_client.post(
        f"/refunds/{adm_ref_id}/approve",
        headers=admin_2_headers,
    )
    assert adm_peer.status_code == 200

    # Listing & detail RBAC (BR-07)
    list_a = billing_client.get("/refunds", headers=cust_a_headers)
    assert list_a.status_code == 200
    assert list_a.json()["total"] == 2

    list_b = billing_client.get("/refunds", headers=cust_b_headers)
    assert list_b.status_code == 200
    assert list_b.json()["total"] == 0

    forbid_filter = billing_client.get(
        f"/refunds?customer_id={ctx['cust_a_id']}",
        headers=cust_b_headers,
    )
    assert forbid_filter.status_code == 403
    assert forbid_filter.json()["code"] == "FORBIDDEN"

    detail_b = billing_client.get(f"/refunds/{cs_ref_id}", headers=cust_b_headers)
    assert detail_b.status_code == 404
    assert detail_b.json()["code"] == "NOT_FOUND"

    bad_page = billing_client.get("/refunds?page_size=101", headers=cs_1_headers)
    assert bad_page.status_code == 422
    assert bad_page.json()["code"] == "VALIDATION_ERROR"


def test_concurrent_double_approve_credits_wallet_only_once(
    billing_client: TestClient,
) -> None:
    """Verify two parallel staff approvals on the same refund serialize cleanly without double credit."""
    ctx = _create_billing_actors(initial_topup=200_000)
    cust_headers = ctx["cust_a_headers"]
    assert isinstance(cust_headers, dict)

    paid = _create_and_pay_order(
        billing_client,
        headers=cust_headers,
        product_id=ctx["prod_100k_id"],  # type: ignore[arg-type]
        promo_code=str(ctx["promo_15k_code"]),
    )
    # Wallet after payment: 200.000 - 85.000 = 115.000
    req = billing_client.post(
        f"/orders/{paid['order']['id']}/refund",  # type: ignore[index]
        headers=cust_headers,
        json={"reason": "Uji paralel dua approver"},
    )
    assert req.status_code == 201
    refund_uuid = uuid.UUID(req.json()["id"])

    staff_ids = [ctx["cs_1_id"], ctx["admin_1_id"]]

    def _worker(staff_id: object) -> str:
        with SessionLocal() as db:
            staff = db.get(User, staff_id)
            assert staff is not None
            try:
                res = approve_refund(db, staff, refund_uuid)
                return f"OK:{res.status.value}"
            except Exception as exc:  # noqa: BLE001
                code = getattr(exc, "code", type(exc).__name__)
                return f"ERR:{code}"

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = sorted(pool.map(_worker, staff_ids))

    assert outcomes == ["ERR:INVALID_STATE_TRANSITION", "OK:APPROVED"]

    with SessionLocal() as db:
        wallet = db.get(Wallet, ctx["wallet_a_id"])
        assert wallet is not None and wallet.balance == 200_000
        assert_wallet_invariant(db, wallet.id)

        promo = db.get(Promo, ctx["promo_15k_id"])
        assert promo is not None and promo.used == 0


def test_concurrent_invoice_generation_produces_unique_sequential_numbers(
    billing_client: TestClient,
) -> None:
    """Verify parallel order payments in the same UTC month never collide on uq_invoices_number."""
    test_year = _pick_unused_future_year()
    target_month = datetime(test_year, 11, 15, 12, 0, 0, tzinfo=timezone.utc)
    offset = int((target_month - datetime.now(timezone.utc)).total_seconds())
    clock.set_offset(offset)

    ctx = _create_billing_actors(initial_topup=2_000_000)
    cust_a_id = ctx["cust_a_id"]
    assert isinstance(cust_a_id, uuid.UUID)
    cust_headers = _fresh_auth_headers(cust_a_id, UserRole.CUSTOMER)

    order_ids: list[uuid.UUID] = []
    for _ in range(4):
        resp = billing_client.post(
            "/orders",
            headers=cust_headers,
            json={"items": [{"product_id": str(ctx["prod_100k_id"]), "qty": 1}]},
        )
        assert resp.status_code == 201
        order_ids.append(uuid.UUID(resp.json()["id"]))

    from app.services.order_service import pay_order_with_wallet

    def _pay_worker(oid: uuid.UUID) -> str:
        with SessionLocal() as db:
            user = db.get(User, cust_a_id)
            assert user is not None
            pay_order_with_wallet(
                db,
                user,
                oid,
                idempotency_key=f"conc-inv-{oid}",
            )
            inv = db.scalar(select(Invoice).where(Invoice.order_id == oid))
            assert inv is not None
            return inv.number

    with ThreadPoolExecutor(max_workers=4) as pool:
        numbers = sorted(pool.map(_pay_worker, order_ids))

    assert numbers == [
        f"NB-{test_year}11-000001",
        f"NB-{test_year}11-000002",
        f"NB-{test_year}11-000003",
        f"NB-{test_year}11-000004",
    ]

