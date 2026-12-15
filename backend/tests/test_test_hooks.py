"""Phase 10 tests for `/test/*` determinism, security guard, reset, seed, clock, and invariants."""

from collections.abc import Generator
from pathlib import Path

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError

from app.core.bug_flags import BugFlag, bug_flags, is_bug_enabled
from app.core.clock import clock
from app.core.config import get_settings
from app.core.database import SessionLocal, engine
from app.core.payment_mode import payment_gateway_state
from app.main import create_app
from app.models.billing import AuditLog, Invoice, Refund
from app.models.enums import OrderStatus
from app.models.order import Order
from app.models.payment import PaymentAttempt, PaymentEvent
from app.models.wallet import WalletLedger


@pytest.fixture(scope="module", autouse=True)
def ensure_migrated_schema() -> Generator[None, None, None]:
    """Ensure PostgreSQL schema is upgraded to head before Phase 10 tests."""
    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    engine.dispose()
    command.upgrade(cfg, "head")
    yield


@pytest.fixture(autouse=True)
def restore_runtime_hooks() -> Generator[None, None, None]:
    """Guarantee clock offset=0, payment mode='success', bug overrides empty, and fresh settings."""
    clock.reset()
    payment_gateway_state.reset()
    bug_flags.reset_runtime_overrides()
    get_settings.cache_clear()
    yield
    clock.reset()
    payment_gateway_state.reset()
    bug_flags.reset_runtime_overrides()
    get_settings.cache_clear()


@pytest.fixture
def hooks_client() -> Generator[TestClient, None, None]:
    """Provide FastAPI TestClient for `/test/*` hook endpoints."""
    get_settings.cache_clear()
    with TestClient(create_app()) as test_client:
        yield test_client
    get_settings.cache_clear()


def _test_secret_headers() -> dict[str, str]:
    return {"X-Test-Secret": get_settings().test_secret}


def test_all_test_endpoints_return_404_without_secret_or_in_production(
    hooks_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify every `/test/*` endpoint returns 404 when secret is missing/wrong or APP_ENV=production."""
    endpoints: list[tuple[str, str, dict[str, object] | None]] = [
        ("POST", "/test/reset", None),
        ("POST", "/test/seed", {"users": [{"role": "CUSTOMER"}]}),
        ("POST", "/test/clock", {"offset_seconds": 0}),
        ("POST", "/test/run-expiry", None),
        ("POST", "/test/payment-mode", {"mode": "success"}),
        ("GET", "/test/invariants", None),
        ("GET", "/test/bugs", None),
        ("POST", "/test/bugs", {"flags": {"BUG_WRONG_ROUNDING": True}}),
    ]

    # 1. Missing X-Test-Secret -> 404 NOT_FOUND
    for method, path, body in endpoints:
        resp = hooks_client.request(method, path, json=body)
        assert resp.status_code == 404, f"Expected 404 without header on {method} {path}"
        assert resp.json()["code"] == "NOT_FOUND"

    # 2. Wrong X-Test-Secret -> 404 NOT_FOUND
    for method, path, body in endpoints:
        resp = hooks_client.request(
            method,
            path,
            headers={"X-Test-Secret": "wrong-secret-value"},
            json=body,
        )
        assert resp.status_code == 404, f"Expected 404 with wrong secret on {method} {path}"
        assert resp.json()["code"] == "NOT_FOUND"

    # 3. APP_ENV=production EVEN WITH valid X-Test-Secret -> 404 NOT_FOUND
    valid_secret = get_settings().test_secret
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("JWT_SECRET", "prod-test-jwt-secret-at-least-32-characters-long")
    monkeypatch.setenv("WEBHOOK_SECRET", "prod-test-webhook-secret-explicit")
    get_settings.cache_clear()

    with TestClient(create_app()) as prod_client:
        for method, path, body in endpoints:
            resp = prod_client.request(
                method,
                path,
                headers={"X-Test-Secret": valid_secret},
                json=body,
            )
            assert resp.status_code == 404, f"Expected 404 in production on {method} {path}"
            assert resp.json()["code"] == "NOT_FOUND"


def test_reset_truncates_append_only_tables_resets_runtime_and_seeds_baseline(
    hooks_client: TestClient,
) -> None:
    """Verify POST /test/reset clears all 14 tables, preserves triggers, resets clock/mode, and seeds baseline."""
    headers = _test_secret_headers()

    # Dirty the runtime state & database first
    assert (
        hooks_client.post("/test/clock", headers=headers, json={"offset_seconds": 7200}).status_code
        == 200
    )
    assert (
        hooks_client.post("/test/payment-mode", headers=headers, json={"mode": "fail"}).status_code
        == 200
    )
    dirty_seed = hooks_client.post(
        "/test/seed",
        headers=headers,
        json={"users": [{"role": "CUSTOMER", "initial_balance": 250_000}]},
    )
    assert dirty_seed.status_code == 200

    # Execute POST /test/reset
    reset_resp = hooks_client.post("/test/reset", headers=headers)
    assert reset_resp.status_code == 200
    data = reset_resp.json()
    assert data["clock_offset_seconds"] == 0
    assert data["payment_mode"] == "success"
    assert data["seeded_products"] == 30
    assert data["seeded_promos"] == 5
    assert data["users"]["admin_email"] == "admin@nusabill.test"
    assert data["users"]["cs_email"] == "cs@nusabill.test"
    assert data["users"]["customer_email"] == "customer@nusabill.test"

    # Verify all transactional & append-only tables are completely empty after reset
    with SessionLocal() as db:
        assert db.scalar(select(func.count(Order.id))) == 0
        assert db.scalar(select(func.count(WalletLedger.id))) == 0
        assert db.scalar(select(func.count(PaymentAttempt.id))) == 0
        assert db.scalar(select(func.count(PaymentEvent.id))) == 0
        assert db.scalar(select(func.count(Invoice.id))) == 0
        assert db.scalar(select(func.count(Refund.id))) == 0
        assert db.scalar(select(func.count(AuditLog.id))) == 0

    # All 3 baseline accounts can log in; admin login writes 1 audit log whose trigger still blocks DELETE
    adm_login = hooks_client.post(
        "/auth/login",
        json={"email": "admin@nusabill.test", "password": "Password123"},
    )
    assert adm_login.status_code == 200

    cs_login = hooks_client.post(
        "/auth/login",
        json={"email": "cs@nusabill.test", "password": "Password123"},
    )
    assert cs_login.status_code == 200

    cust_login = hooks_client.post(
        "/auth/login",
        json={"email": "customer@nusabill.test", "password": "Password123"},
    )
    assert cust_login.status_code == 200
    cust_auth = {"Authorization": f"Bearer {cust_login.json()['access_token']}"}

    wallet_resp = hooks_client.get("/me/wallet", headers=cust_auth)
    assert wallet_resp.status_code == 200
    assert wallet_resp.json()["balance"] == 0

    ledger_resp = hooks_client.get("/me/ledger", headers=cust_auth)
    assert ledger_resp.status_code == 200
    assert ledger_resp.json()["total"] == 0

    # Verify append-only DB trigger on audit_logs was NOT weakened by TRUNCATE
    with SessionLocal() as db:
        with pytest.raises(DBAPIError):
            db.execute(text("DELETE FROM audit_logs"))
        db.rollback()

    # Consecutive POST /test/reset remains idempotent and leaves invariants green
    reset_again = hooks_client.post("/test/reset", headers=headers)
    assert reset_again.status_code == 200
    assert reset_again.json()["seeded_products"] == 30
    assert reset_again.json()["seeded_promos"] == 5

    inv_resp = hooks_client.get("/test/invariants", headers=headers)
    assert inv_resp.status_code == 200
    assert inv_resp.json()["ok"] is True
    assert inv_resp.json()["checked_wallets"] == 1
    assert inv_resp.json()["violations"] == []


def test_seed_creates_users_balances_promos_and_all_order_states_preserving_invariants(
    hooks_client: TestClient,
) -> None:
    """Verify POST /test/seed supports all 10 OrderStatus values and keeps GET /test/invariants ok."""
    headers = _test_secret_headers()
    assert hooks_client.post("/test/reset", headers=headers).status_code == 200

    # Validation edge cases on POST /test/seed
    assert hooks_client.post("/test/seed", headers=headers, json={}).status_code == 422
    assert (
        hooks_client.post(
            "/test/seed",
            headers=headers,
            json={"users": [{"role": "CS", "initial_balance": 50_000}]},
        ).status_code
        == 422
    )

    all_statuses = [st.value for st in OrderStatus]
    seed_payload = {
        "users": [
            {
                "key": "vip_buyer",
                "email": "vip.buyer@nusabill.test",
                "full_name": "VIP Buyer",
                "role": "CUSTOMER",
                "initial_balance": 400_000,
            },
            {
                "key": "extra_cs",
                "email": "extra.cs@nusabill.test",
                "full_name": "Extra CS",
                "role": "CS",
            },
        ],
        "promos": [
            {
                "key": "promo_10pct",
                "code": "SEED10PCT",
                "discount_type": "PERCENT",
                "value": 1_000,
                "max_discount": 20_000,
                "min_spend": 10_000,
                "quota": 50,
            },
            {
                "key": "promo_free",
                "code": "SEEDFREE100",
                "discount_type": "PERCENT",
                "value": 10_000,
                "quota": 10,
            },
        ],
        "orders": [
            {
                "customer_key": "vip_buyer",
                "items": [{"sku": "PULSA-REG-100K", "qty": 1}],
                "status": st_val,
                "promo_key": "promo_10pct",
            }
            for st_val in all_statuses
        ],
    }

    seed_resp = hooks_client.post("/test/seed", headers=headers, json=seed_payload)
    assert seed_resp.status_code == 200
    body = seed_resp.json()
    assert len(body["users"]) == 2
    assert len(body["promos"]) == 2
    assert len(body["orders"]) == len(all_statuses)

    # Initial balance Rp400.000 + 1 REFUNDED order of Rp90.000 (Rp100k - 10% Rp10k) = Rp490.000
    vip_res = next(u for u in body["users"] if u["key"] == "vip_buyer")
    assert vip_res["wallet_balance"] == 490_000

    orders_by_status = {o["status"]: o for o in body["orders"]}

    # Unpaid states have no invoice; paid/post-paid states have sequential invoices
    for unpaid_st in ("DRAFT", "PENDING_PAYMENT", "CANCELLED", "EXPIRED"):
        assert orders_by_status[unpaid_st]["invoice_id"] is None
        assert orders_by_status[unpaid_st]["refund_id"] is None

    for paid_st in (
        "PAID",
        "PROCESSING",
        "COMPLETED",
        "REFUND_REQUESTED",
        "REFUNDED",
        "REFUND_REJECTED",
    ):
        assert orders_by_status[paid_st]["total"] == 90_000
        assert orders_by_status[paid_st]["invoice_id"] is not None
        assert orders_by_status[paid_st]["invoice_number"].startswith("NB-")

    # REFUND_REQUESTED order created via /test/seed can immediately be approved by CS via real API!
    cs_login = hooks_client.post(
        "/auth/login",
        json={"email": "extra.cs@nusabill.test", "password": "Password123"},
    )
    assert cs_login.status_code == 200
    cs_auth = {"Authorization": f"Bearer {cs_login.json()['access_token']}"}

    seeded_req_refund_id = orders_by_status["REFUND_REQUESTED"]["refund_id"]
    assert seeded_req_refund_id is not None
    approve_resp = hooks_client.post(
        f"/refunds/{seeded_req_refund_id}/approve",
        headers=cs_auth,
        json={"reason": "Approved directly after /test/seed"},
    )
    assert approve_resp.status_code == 200
    assert approve_resp.json()["status"] == "APPROVED"

    # Seeding a refund status on a Rp0 order is cleanly rejected with 422 VALIDATION_ERROR
    zero_refund_resp = hooks_client.post(
        "/test/seed",
        headers=headers,
        json={
            "orders": [
                {
                    "customer_email": "vip.buyer@nusabill.test",
                    "items": [{"sku": "PULSA-REG-25K", "qty": 1}],
                    "promo_code": "SEEDFREE100",
                    "status": "REFUND_REQUESTED",
                }
            ]
        },
    )
    assert zero_refund_resp.status_code == 422
    assert zero_refund_resp.json()["code"] == "VALIDATION_ERROR"

    # Global wallet ledger invariant MUST remain completely clean
    inv = hooks_client.get("/test/invariants", headers=headers)
    assert inv.status_code == 200
    assert inv.json()["ok"] is True
    assert inv.json()["violations"] == []


def test_clock_offset_and_advance_drive_deterministic_order_expiry(
    hooks_client: TestClient,
) -> None:
    """Verify POST /test/clock (`offset_seconds` & `advance_seconds`) and POST /test/run-expiry."""
    headers = _test_secret_headers()
    assert hooks_client.post("/test/reset", headers=headers).status_code == 200

    # Ambiguous or empty clock payloads -> 422 VALIDATION_ERROR
    assert hooks_client.post("/test/clock", headers=headers, json={}).status_code == 422
    assert (
        hooks_client.post(
            "/test/clock",
            headers=headers,
            json={"offset_seconds": 60, "advance_seconds": 60},
        ).status_code
        == 422
    )

    # Seed a PENDING_PAYMENT order at t=0
    seed_resp = hooks_client.post(
        "/test/seed",
        headers=headers,
        json={
            "orders": [
                {
                    "customer_email": "customer@nusabill.test",
                    "items": [{"sku": "DATA-HARIAN-1GB", "qty": 1}],
                    "status": "PENDING_PAYMENT",
                }
            ]
        },
    )
    assert seed_resp.status_code == 200
    order_id = seed_resp.json()["orders"][0]["id"]

    # At +14 minutes (840s), order is NOT expired yet
    c1 = hooks_client.post("/test/clock", headers=headers, json={"advance_seconds": 840})
    assert c1.status_code == 200
    assert c1.json()["offset_seconds"] == 840

    exp_early = hooks_client.post("/test/run-expiry", headers=headers)
    assert exp_early.status_code == 200
    assert exp_early.json()["expired_count"] == 0

    # Advance another +61s (cumulative 901s > 15m) -> run-expiry transitions order to EXPIRED
    c2 = hooks_client.post("/test/clock", headers=headers, json={"advance_seconds": 61})
    assert c2.status_code == 200
    assert c2.json()["offset_seconds"] == 901

    exp_due = hooks_client.post("/test/run-expiry", headers=headers)
    assert exp_due.status_code == 200
    assert exp_due.json()["expired_count"] == 1
    assert order_id in exp_due.json()["expired_order_ids"]

    # Reset clock back to real UTC via offset_seconds=0
    c_reset = hooks_client.post("/test/clock", headers=headers, json={"offset_seconds": 0})
    assert c_reset.status_code == 200
    assert c_reset.json()["offset_seconds"] == 0


def test_bug_flags_hook_manages_runtime_overrides_and_reset_preserves_env_defaults(
    hooks_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify `/test/bugs` contract, validation, two-layer reset, and production hard-off guard.

    Intentionally tests ONLY the flag registry/hook contract and does NOT execute business
    endpoints against active bugs (catching injected bugs is reserved for the QA test suite).
    """
    headers = _test_secret_headers()

    # 1. Default state: all 8 core flags exist and default to False
    init_resp = hooks_client.get("/test/bugs", headers=headers)
    assert init_resp.status_code == 200
    init_body = init_resp.json()
    expected_names = [flag.value for flag in BugFlag]
    assert list(init_body["flags"].keys()) == expected_names
    assert all(val is False for val in init_body["flags"].values())
    assert init_body["active_flags"] == []
    assert init_body["runtime_overrides"] == {}

    # 2. Validation: empty payload, unknown flag name, or non-strict boolean -> 422 VALIDATION_ERROR
    assert hooks_client.post("/test/bugs", headers=headers, json={}).status_code == 422
    assert (
        hooks_client.post(
            "/test/bugs",
            headers=headers,
            json={"flags": {"BUG_NON_EXISTENT": True}},
        ).status_code
        == 422
    )
    assert (
        hooks_client.post(
            "/test/bugs",
            headers=headers,
            json={"flags": {"BUG_DOUBLE_CHARGE": "true"}},
        ).status_code
        == 422
    )

    # 3. Runtime override via POST /test/bugs
    toggle_resp = hooks_client.post(
        "/test/bugs",
        headers=headers,
        json={"flags": {"BUG_IDOR_ORDER": True, "BUG_STATE_SKIP": True}},
    )
    assert toggle_resp.status_code == 200
    assert toggle_resp.json()["active_flags"] == ["BUG_IDOR_ORDER", "BUG_STATE_SKIP"]
    assert toggle_resp.json()["runtime_overrides"] == {
        "BUG_IDOR_ORDER": True,
        "BUG_STATE_SKIP": True,
    }

    # 4. Base env + POST /test/reset: clears runtime overrides while keeping container env defaults
    monkeypatch.setenv("BUG_WRONG_ROUNDING", "true")
    get_settings.cache_clear()

    reset_resp = hooks_client.post("/test/reset", headers=headers)
    assert reset_resp.status_code == 200

    after_reset = hooks_client.get("/test/bugs", headers=headers)
    assert after_reset.status_code == 200
    after_body = after_reset.json()
    assert after_body["runtime_overrides"] == {}
    assert after_body["env_defaults"]["BUG_WRONG_ROUNDING"] is True
    assert after_body["active_flags"] == ["BUG_WRONG_ROUNDING"]

    # Runtime override can even temporarily disable an env-enabled flag, and reset=True restores env
    override_off = hooks_client.post(
        "/test/bugs",
        headers=headers,
        json={"flags": {"BUG_WRONG_ROUNDING": False}},
    )
    assert override_off.status_code == 200
    assert override_off.json()["active_flags"] == []

    explicit_reset = hooks_client.post(
        "/test/bugs",
        headers=headers,
        json={"reset": True},
    )
    assert explicit_reset.status_code == 200
    assert explicit_reset.json()["active_flags"] == ["BUG_WRONG_ROUNDING"]

    # 5. Production hard-off safety: even if env & runtime override were set, production forces False
    bug_flags.update_overrides({BugFlag.BUG_IDOR_ORDER: True})
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("JWT_SECRET", "prod-test-jwt-secret-at-least-32-characters-long")
    monkeypatch.setenv("WEBHOOK_SECRET", "prod-test-webhook-secret-explicit")
    get_settings.cache_clear()

    for flag in BugFlag:
        assert is_bug_enabled(flag) is False
