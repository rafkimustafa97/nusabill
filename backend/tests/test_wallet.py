"""Phase 4 tests for wallet, ledger, top-up limits, /test/invariants, and PostgreSQL concurrency."""

from collections.abc import Generator
from concurrent.futures import ThreadPoolExecutor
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
from app.models.enums import (
    LedgerRefType,
    LedgerType,
    PaymentAttemptStatus,
    PaymentPurpose,
    UserRole,
    UserStatus,
)
from app.models.payment import PaymentAttempt
from app.models.user import User
from app.models.wallet import Wallet
from app.services.wallet_service import (
    assert_wallet_invariant,
    credit_wallet_in_tx,
    debit_wallet_in_tx,
    topup_wallet_instant,
)


@pytest.fixture(scope="module", autouse=True)
def ensure_migrated_schema() -> Generator[None, None, None]:
    """Ensure PostgreSQL schema is migrated to head before wallet tests."""
    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    engine.dispose()
    command.upgrade(cfg, "head")
    yield


@pytest.fixture(autouse=True)
def reset_virtual_clock() -> Generator[None, None, None]:
    """Reset clock offset before and after every wallet test."""
    clock.reset()
    yield
    clock.reset()


@pytest.fixture
def wallet_client() -> Generator[TestClient, None, None]:
    """Provide FastAPI TestClient for wallet and /test/invariants endpoints."""
    get_settings.cache_clear()
    with TestClient(create_app()) as test_client:
        yield test_client
    get_settings.cache_clear()


def _create_customer_with_token() -> tuple[uuid.UUID, uuid.UUID, dict[str, str]]:
    """Create an isolated CUSTOMER + Wallet(0) and return (user_id, wallet_id, headers)."""
    suffix = uuid.uuid4().hex[:10]
    with SessionLocal() as db:
        user = User(
            email=f"wallet.{suffix}@nusabill.test",
            password_hash=hash_password("Password123"),
            full_name="Wallet Tester",
            role=UserRole.CUSTOMER,
            status=UserStatus.ACTIVE,
        )
        db.add(user)
        db.flush()

        wallet = Wallet(user_id=user.id, balance=0)
        db.add(wallet)
        db.commit()

        token, _ = create_access_token(user.id, user.role)
        return user.id, wallet.id, {"Authorization": f"Bearer {token}"}


def test_topup_wallet_ledger_pagination_and_idempotency(
    wallet_client: TestClient,
) -> None:
    """Verify GET /me/wallet, POST /wallet/topup, payment_attempts record, idempotency, and ledger."""
    user_id, wallet_id, headers = _create_customer_with_token()

    # Initial balance = 0
    init_res = wallet_client.get("/me/wallet", headers=headers)
    assert init_res.status_code == 200
    assert init_res.json()["balance"] == 0

    # Instant top-up with explicit Idempotency-Key
    idem_key = f"idem-topup-{uuid.uuid4().hex}"
    topup_1 = wallet_client.post(
        "/wallet/topup",
        headers={**headers, "Idempotency-Key": idem_key},
        json={"amount": 150_000},
    )
    assert topup_1.status_code == 200
    t1_body = topup_1.json()
    assert t1_body["status"] == "PAID"
    assert t1_body["amount"] == 150_000
    assert t1_body["fee"] == 0
    assert t1_body["wallet_balance"] == 150_000

    # Verify PaymentAttempt row in DB
    with SessionLocal() as db:
        attempt = db.get(PaymentAttempt, uuid.UUID(t1_body["attempt_id"]))
        assert attempt is not None
        assert attempt.purpose == PaymentPurpose.TOPUP
        assert attempt.status == PaymentAttemptStatus.PAID
        assert attempt.paid_amount == 150_000
        assert attempt.user_id == user_id
        assert_wallet_invariant(db, wallet_id)

    # Repeating with same Idempotency-Key and same amount does NOT double-credit (BR-02)
    topup_dup = wallet_client.post(
        "/wallet/topup",
        headers={**headers, "Idempotency-Key": idem_key},
        json={"amount": 150_000},
    )
    assert topup_dup.status_code == 200
    assert topup_dup.json()["attempt_id"] == t1_body["attempt_id"]
    assert topup_dup.json()["wallet_balance"] == 150_000

    # Same Idempotency-Key with different amount returns 409 IDEMPOTENCY_CONFLICT (BR-02)
    topup_conflict = wallet_client.post(
        "/wallet/topup",
        headers={**headers, "Idempotency-Key": idem_key},
        json={"amount": 200_000},
    )
    assert topup_conflict.status_code == 409
    assert topup_conflict.json()["code"] == "IDEMPOTENCY_CONFLICT"

    # Second distinct top-up + debit to verify GET /me/ledger ordering & filtering
    clock.advance(5)
    topup_2 = wallet_client.post(
        "/wallet/topup",
        headers=headers,
        json={"amount": 50_000},
    )
    assert topup_2.status_code == 200
    assert topup_2.json()["wallet_balance"] == 200_000

    clock.advance(5)
    with SessionLocal() as db:
        debit_wallet_in_tx(
            db,
            user_id=user_id,
            amount=35_000,
            ledger_type=LedgerType.PURCHASE,
            ref_type=LedgerRefType.ORDER,
            ref_id=uuid.uuid4(),
            description="Sample order debit",
        )
        db.commit()
        assert_wallet_invariant(db, wallet_id)

    # Wallet balance is now 165_000
    bal_res = wallet_client.get("/me/wallet", headers=headers)
    assert bal_res.json()["balance"] == 165_000

    # Ledger has 3 entries ordered newest first (-35000, +50000, +150000)
    ledger_res = wallet_client.get("/me/ledger?page=1&page_size=2", headers=headers)
    assert ledger_res.status_code == 200
    l_body = ledger_res.json()
    assert l_body["total"] == 3
    assert l_body["total_pages"] == 2
    assert [item["amount"] for item in l_body["items"]] == [-35_000, 50_000]

    # Filter ledger by type=PURCHASE
    purchase_only = wallet_client.get("/me/ledger?type=PURCHASE", headers=headers)
    assert purchase_only.status_code == 200
    assert purchase_only.json()["total"] == 1
    assert purchase_only.json()["items"][0]["amount"] == -35_000


def test_topup_per_tx_and_daily_utc_limits_and_rbac(
    wallet_client: TestClient,
) -> None:
    """Verify Rp10k..Rp10M per-tx limit, Rp20M/day UTC cap (BR-18), and CUSTOMER-only RBAC."""
    user_id, wallet_id, headers = _create_customer_with_token()

    # Below minimum Rp10,000 -> 422 PAYMENT_AMOUNT_OUT_OF_RANGE
    below_min = wallet_client.post(
        "/wallet/topup",
        headers=headers,
        json={"amount": 9_999},
    )
    assert below_min.status_code == 422
    assert below_min.json()["code"] == "PAYMENT_AMOUNT_OUT_OF_RANGE"

    # Above maximum per transaction Rp10,000,000 -> 422 PAYMENT_AMOUNT_OUT_OF_RANGE
    above_max = wallet_client.post(
        "/wallet/topup",
        headers=headers,
        json={"amount": 10_000_001},
    )
    assert above_max.status_code == 422
    assert above_max.json()["code"] == "PAYMENT_AMOUNT_OUT_OF_RANGE"

    # Float amount -> 422 VALIDATION_ERROR (StrictInt rejects floats)
    float_amt = wallet_client.post(
        "/wallet/topup",
        headers=headers,
        json={"amount": 10000.5},
    )
    assert float_amt.status_code == 422
    assert float_amt.json()["code"] == "VALIDATION_ERROR"

    # Two Rp10,000,000 top-ups reach Rp20,000,000 daily UTC limit
    assert (
        wallet_client.post("/wallet/topup", headers=headers, json={"amount": 10_000_000}).status_code
        == 200
    )
    assert (
        wallet_client.post("/wallet/topup", headers=headers, json={"amount": 10_000_000}).status_code
        == 200
    )

    # Third top-up on same UTC day exceeds Rp20,000,000 -> 422 PAYMENT_AMOUNT_OUT_OF_RANGE
    over_daily = wallet_client.post(
        "/wallet/topup",
        headers=headers,
        json={"amount": 10_000},
    )
    assert over_daily.status_code == 422
    assert over_daily.json()["code"] == "PAYMENT_AMOUNT_OUT_OF_RANGE"

    # Shift clock +1 UTC day -> issue fresh 15m JWT for the new day -> daily quota resets!
    clock.advance(24 * 3600)
    next_day_token, _ = create_access_token(user_id, UserRole.CUSTOMER)
    next_day_headers = {"Authorization": f"Bearer {next_day_token}"}
    next_day = wallet_client.post(
        "/wallet/topup",
        headers=next_day_headers,
        json={"amount": 10_000},
    )
    assert next_day.status_code == 200
    assert next_day.json()["wallet_balance"] == 20_010_000

    with SessionLocal() as db:
        assert_wallet_invariant(db, wallet_id)

        # CS and ADMIN are forbidden from customer wallet endpoints (403 FORBIDDEN)
        cs_user = User(
            email=f"cs.wal.{uuid.uuid4().hex[:8]}@nusabill.test",
            password_hash=hash_password("Password123"),
            full_name="CS User",
            role=UserRole.CS,
            status=UserStatus.ACTIVE,
        )
        db.add(cs_user)
        db.commit()
        cs_tok, _ = create_access_token(cs_user.id, cs_user.role)

    cs_res = wallet_client.get(
        "/me/wallet",
        headers={"Authorization": f"Bearer {cs_tok}"},
    )
    assert cs_res.status_code == 403
    assert cs_res.json()["code"] == "FORBIDDEN"


def test_invariants_endpoint_security_and_verification(
    wallet_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """GET /test/invariants returns 404 without valid secret or in production, 200 when valid."""
    secret = get_settings().test_secret

    # Missing X-Test-Secret -> 404 NOT_FOUND
    no_secret = wallet_client.get("/test/invariants")
    assert no_secret.status_code == 404
    assert no_secret.json()["code"] == "NOT_FOUND"

    # Wrong X-Test-Secret -> 404 NOT_FOUND
    bad_secret = wallet_client.get(
        "/test/invariants",
        headers={"X-Test-Secret": "wrong-secret"},
    )
    assert bad_secret.status_code == 404
    assert bad_secret.json()["code"] == "NOT_FOUND"

    # Valid X-Test-Secret in development -> 200 OK and ok=True
    ok_res = wallet_client.get(
        "/test/invariants",
        headers={"X-Test-Secret": secret},
    )
    assert ok_res.status_code == 200
    body = ok_res.json()
    assert body["ok"] is True
    assert body["violations"] == []
    assert body["checked_wallets"] >= 1

    # In production, even with the RIGHT X-Test-Secret -> 404 NOT_FOUND
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("JWT_SECRET", "production-strong-jwt-secret-key-at-least-32-chars")
    monkeypatch.setenv("WEBHOOK_SECRET", "production-strong-webhook-secret")
    monkeypatch.setenv("TEST_SECRET", "production-strong-test-secret")
    get_settings.cache_clear()

    with TestClient(create_app()) as prod_client:
        prod_res = prod_client.get(
            "/test/invariants",
            headers={"X-Test-Secret": "production-strong-test-secret"},
        )
    assert prod_res.status_code == 404
    assert prod_res.json()["code"] == "NOT_FOUND"
    get_settings.cache_clear()


@pytest.mark.parametrize("round_idx", range(5))
def test_concurrent_two_parallel_debits_never_overdraw_wallet(round_idx: int) -> None:
    """BR-01 & BR-09 (5 rounds): Two simultaneous Rp40k debits on Rp50k balance -> 1 ok, 1 409."""
    user_id, wallet_id, _ = _create_customer_with_token()

    with SessionLocal() as db:
        credit_wallet_in_tx(
            db,
            user_id=user_id,
            amount=50_000,
            ledger_type=LedgerType.TOPUP,
            ref_type=LedgerRefType.PAYMENT_ATTEMPT,
            ref_id=uuid.uuid4(),
            description=f"Seed round {round_idx}",
        )
        db.commit()

    barrier = threading.Barrier(2)

    def worker() -> str:
        with SessionLocal() as thread_db:
            # Establish DB connection before barrier so both threads hit FOR UPDATE simultaneously
            thread_db.execute(select(1))
            barrier.wait(timeout=10)
            try:
                debit_wallet_in_tx(
                    thread_db,
                    user_id=user_id,
                    amount=40_000,
                    ledger_type=LedgerType.PURCHASE,
                    ref_type=LedgerRefType.ORDER,
                    ref_id=uuid.uuid4(),
                    description="Concurrent purchase",
                )
                thread_db.commit()
                return "SUCCESS"
            except AppError as exc:
                thread_db.rollback()
                return exc.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(lambda _: worker(), range(2)))

    assert sorted(outcomes) == ["INSUFFICIENT_BALANCE", "SUCCESS"]

    with SessionLocal() as verify_db:
        assert_wallet_invariant(verify_db, wallet_id)
        wallet = verify_db.get(Wallet, wallet_id)
        assert wallet is not None
        assert wallet.balance == 10_000


def test_concurrent_ten_parallel_debits_and_parallel_daily_topup_cap(
    wallet_client: TestClient,
) -> None:
    """Stress concurrency: 10 parallel Rp30k debits on Rp100k (3 ok, 7 409) + 2 parallel Rp10M+10M topups."""
    user_id, wallet_id, _ = _create_customer_with_token()

    # 1. Parallel daily top-up cap test: pre-load Rp8M, then fire two parallel Rp8M top-ups (total would be 24M > 20M)
    with SessionLocal() as db:
        topup_wallet_instant(db, user_id=user_id, amount=8_000_000)

    topup_barrier = threading.Barrier(2)

    def topup_worker() -> str:
        with SessionLocal() as thread_db:
            thread_db.execute(select(1))
            topup_barrier.wait(timeout=10)
            try:
                topup_wallet_instant(thread_db, user_id=user_id, amount=8_000_000)
                return "PAID"
            except AppError as exc:
                thread_db.rollback()
                return exc.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        topup_outcomes = list(pool.map(lambda _: topup_worker(), range(2)))

    assert sorted(topup_outcomes) == ["PAID", "PAYMENT_AMOUNT_OUT_OF_RANGE"]

    with SessionLocal() as db:
        assert_wallet_invariant(db, wallet_id)
        wallet = db.get(Wallet, wallet_id)
        assert wallet is not None
        assert wallet.balance == 16_000_000

    # 2. 10 parallel debits of Rp30k on a fresh Rp100k wallet -> exactly 3 succeed, 7 fail
    user2_id, wallet2_id, _ = _create_customer_with_token()
    with SessionLocal() as db:
        credit_wallet_in_tx(
            db,
            user_id=user2_id,
            amount=100_000,
            ledger_type=LedgerType.TOPUP,
            ref_type=LedgerRefType.PAYMENT_ATTEMPT,
            ref_id=uuid.uuid4(),
        )
        db.commit()

    debit_barrier = threading.Barrier(10)

    def debit_worker() -> str:
        with SessionLocal() as thread_db:
            thread_db.execute(select(1))
            debit_barrier.wait(timeout=10)
            try:
                debit_wallet_in_tx(
                    thread_db,
                    user_id=user2_id,
                    amount=30_000,
                    ledger_type=LedgerType.PURCHASE,
                    ref_type=LedgerRefType.ORDER,
                    ref_id=uuid.uuid4(),
                )
                thread_db.commit()
                return "SUCCESS"
            except AppError as exc:
                thread_db.rollback()
                return exc.code

    with ThreadPoolExecutor(max_workers=10) as pool:
        debit_outcomes = list(pool.map(lambda _: debit_worker(), range(10)))

    assert debit_outcomes.count("SUCCESS") == 3
    assert debit_outcomes.count("INSUFFICIENT_BALANCE") == 7

    with SessionLocal() as db:
        assert_wallet_invariant(db, wallet2_id)
        w2 = db.get(Wallet, wallet2_id)
        assert w2 is not None
        assert w2.balance == 10_000

    # Global /test/invariants confirms every wallet in DB satisfies balance == SUM(ledger)
    inv_res = wallet_client.get(
        "/test/invariants",
        headers={"X-Test-Secret": get_settings().test_secret},
    )
    assert inv_res.status_code == 200
    assert inv_res.json()["ok"] is True
