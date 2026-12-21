"""Phase 13 tests for idempotent demo seed (1/2/10/30/5/50), staging vs demo guards, CORS, and pooler config."""

from collections.abc import Generator
from pathlib import Path

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import func, select

from app.core.bug_flags import BugFlag, bug_flags, is_bug_enabled
from app.core.clock import clock
from app.core.config import Settings, get_settings
from app.core.database import SessionLocal, build_engine_connect_args, engine
from app.core.payment_mode import payment_gateway_state
from app.main import create_app
from app.models.catalog import Product, Promo
from app.models.enums import OrderStatus, UserRole
from app.models.order import Order
from app.models.user import User
from app.services.seed_service import seed_demo_dataset
from app.services.test_hook_service import reset_and_seed_baseline
from app.services.wallet_service import check_all_wallet_invariants


@pytest.fixture(scope="module", autouse=True)
def ensure_migrated_schema() -> Generator[None, None, None]:
    """Ensure PostgreSQL schema is upgraded to head before Phase 13 tests."""
    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    engine.dispose()
    command.upgrade(cfg, "head")
    yield


@pytest.fixture(autouse=True)
def restore_runtime_state() -> Generator[None, None, None]:
    """Restore clean runtime hooks and settings cache around each test."""
    clock.reset()
    payment_gateway_state.reset()
    bug_flags.reset_runtime_overrides()
    get_settings.cache_clear()
    yield
    clock.reset()
    payment_gateway_state.reset()
    bug_flags.reset_runtime_overrides()
    get_settings.cache_clear()


def test_demo_env_disables_test_hooks_and_bug_flags_and_enforces_strict_cors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify APP_ENV=demo blocks `/test/*` (404), forces BUG_* False, and rejects wildcard CORS."""
    # 1. Wildcard CORS_ORIGINS="*" must fail validation outside development/test
    with pytest.raises(ValueError, match="CORS_ORIGINS"):
        Settings(
            APP_ENV="staging",
            JWT_SECRET="staging-strong-jwt-secret-at-least-32-characters",
            WEBHOOK_SECRET="staging-strong-webhook-secret-value",
            TEST_SECRET="staging-strong-test-secret-value",
            CORS_ORIGINS="*",
        )

    # 2. APP_ENV=demo disables `/test/*` (404) and forces BUG_* False even with valid secret/env
    monkeypatch.setenv("APP_ENV", "demo")
    monkeypatch.setenv("JWT_SECRET", "demo-strong-jwt-secret-at-least-32-characters-long")
    monkeypatch.setenv("WEBHOOK_SECRET", "demo-strong-webhook-secret-explicit")
    monkeypatch.setenv("TEST_SECRET", "demo-strong-test-secret-explicit")
    monkeypatch.setenv("CORS_ORIGINS", "https://nusabill-demo.vercel.app")
    monkeypatch.setenv("BUG_IDOR_ORDER", "true")
    get_settings.cache_clear()

    bug_flags.update_overrides({BugFlag.BUG_DOUBLE_CHARGE: True})
    for flag in BugFlag:
        assert is_bug_enabled(flag) is False

    with TestClient(create_app()) as demo_client:
        resp = demo_client.get(
            "/test/invariants",
            headers={"X-Test-Secret": "demo-strong-test-secret-explicit"},
        )
        assert resp.status_code == 404
        assert resp.json()["code"] == "NOT_FOUND"

        # Preflight CORS check: allowed origin gets explicit methods/headers (no wildcard '*')
        preflight = demo_client.options(
            "/products",
            headers={
                "Origin": "https://nusabill-demo.vercel.app",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert preflight.status_code == 200
        assert (
            preflight.headers.get("access-control-allow-origin")
            == "https://nusabill-demo.vercel.app"
        )
        allow_methods = preflight.headers.get("access-control-allow-methods", "")
        assert "*" not in allow_methods
        assert "GET" in allow_methods and "POST" in allow_methods

    # 3. APP_ENV=staging keeps `/test/*` active when strong X-Test-Secret matches
    monkeypatch.setenv("APP_ENV", "staging")
    monkeypatch.setenv("CORS_ORIGINS", "https://nusabill-staging.vercel.app")
    get_settings.cache_clear()

    with TestClient(create_app()) as staging_client:
        ok_resp = staging_client.get(
            "/test/invariants",
            headers={"X-Test-Secret": "demo-strong-test-secret-explicit"},
        )
        assert ok_resp.status_code == 200


def test_supabase_pooler_port_6543_disables_prepared_statements_and_direct_url_for_migrations() -> None:
    """Verify port 6543 disables psycopg3 prepared statements while Alembic prefers DIRECT_DATABASE_URL."""
    pooled_settings = Settings(
        APP_ENV="development",
        DATABASE_URL="postgresql+psycopg://postgres.ref:pwd@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres",
        DIRECT_DATABASE_URL="postgresql+psycopg://postgres.ref:pwd@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres",
    )
    assert build_engine_connect_args(pooled_settings) == {"prepare_threshold": None}
    assert ":5432/" in pooled_settings.migration_database_url

    direct_settings = Settings(
        APP_ENV="development",
        DATABASE_URL="postgresql+psycopg://nusabill:pwd@localhost:5432/nusabill",
    )
    assert build_engine_connect_args(direct_settings) == {}
    assert direct_settings.migration_database_url == direct_settings.database_url


def test_demo_seed_is_idempotent_creates_1_2_10_30_5_50_and_preserves_invariants() -> None:
    """Verify `seed_demo_dataset` creates 1 admin, 2 CS, 10 customers, 30 products, 5 promos, 50 orders idempotently."""
    with SessionLocal() as db:
        reset_and_seed_baseline(db)

        first_summary = seed_demo_dataset(db)
        second_summary = seed_demo_dataset(db)

        assert first_summary["admins"] == 1
        assert first_summary["cs_users"] == 2
        assert first_summary["customers"] == 10
        assert first_summary["products"] == 30
        assert first_summary["promos"] == 5
        assert first_summary["orders_total"] == 50
        assert first_summary["orders_created"] == 50
        assert second_summary["orders_created"] == 0
        assert second_summary["orders_total"] == 50

        # Verify exact DB row counts after 2 consecutive runs
        assert (
            db.scalar(select(func.count(User.id)).where(User.role == UserRole.ADMIN))
            == 1
        )
        assert (
            db.scalar(select(func.count(User.id)).where(User.role == UserRole.CS))
            == 2
        )
        assert (
            db.scalar(select(func.count(User.id)).where(User.role == UserRole.CUSTOMER))
            == 10
        )
        assert db.scalar(select(func.count(Product.id))) == 30
        assert db.scalar(select(func.count(Promo.id))) == 5
        assert db.scalar(select(func.count(Order.id))) == 50

        # Verify orders span all 10 OrderStatus values
        distinct_statuses = set(db.scalars(select(Order.status).distinct()).all())
        assert distinct_statuses == set(OrderStatus)

        # Verify wallet ledger invariant holds across all 10 customer wallets
        inv = check_all_wallet_invariants(db)
        assert inv.ok is True
        assert inv.checked_wallets == 10
        assert inv.violations == []

        # Restore clean baseline after test
        reset_and_seed_baseline(db)
