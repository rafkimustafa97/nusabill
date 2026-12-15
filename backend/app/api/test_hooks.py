"""Test-only observability and determinism endpoints (protected by APP_ENV & X-Test-Secret)."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.deps import require_test_access
from app.core.payment_mode import payment_gateway_state
from app.schemas.order import ExpiryJobResponse
from app.schemas.payment import PaymentModeRequest, PaymentModeResponse
from app.schemas.test_hooks import (
    TestBugsRequest,
    TestBugsResponse,
    TestClockRequest,
    TestClockResponse,
    TestResetResponse,
    TestSeedRequest,
    TestSeedResponse,
)
from app.schemas.wallet import InvariantsCheckResponse
from app.services.order_service import run_order_expiry_job
from app.services.test_hook_service import (
    get_bug_flags_state,
    reset_and_seed_baseline,
    seed_custom_scenario,
    update_bug_flags_state,
    update_virtual_clock,
)
from app.services.wallet_service import check_all_wallet_invariants

router = APIRouter(
    prefix="/test",
    tags=["test-only"],
    dependencies=[Depends(require_test_access)],
)


@router.post("/reset", response_model=TestResetResponse)
def reset_test_environment(db: Session = Depends(get_db)) -> TestResetResponse:
    """Truncate all 14 tables, reset clock & gateway mode, and seed 3 users + 30 products + 5 promos."""
    return reset_and_seed_baseline(db)


@router.post("/seed", response_model=TestSeedResponse)
def seed_test_data(
    payload: TestSeedRequest,
    db: Session = Depends(get_db),
) -> TestSeedResponse:
    """Seed custom users, initial wallet balances, promos, and orders in any status preserving invariants."""
    return seed_custom_scenario(db, payload)


@router.post("/clock", response_model=TestClockResponse)
def configure_test_clock(payload: TestClockRequest) -> TestClockResponse:
    """Set absolute UTC clock offset (`offset_seconds`) or shift relatively (`advance_seconds`)."""
    return update_virtual_clock(payload)


@router.post("/run-expiry", response_model=ExpiryJobResponse)
def trigger_order_expiry(db: Session = Depends(get_db)) -> ExpiryJobResponse:
    """Manually run the 15-minute PENDING_PAYMENT order expiry job using virtual clock."""
    return run_order_expiry_job(db)


@router.post("/payment-mode", response_model=PaymentModeResponse)
def set_fake_payment_mode(payload: PaymentModeRequest) -> PaymentModeResponse:
    """Configure fake payment gateway mode (`success`, `fail`, `timeout`, `delayed-callback`)."""
    updated = payment_gateway_state.set_mode(payload.mode)
    return PaymentModeResponse(mode=updated)


@router.get("/invariants", response_model=InvariantsCheckResponse)
def get_invariants(db: Session = Depends(get_db)) -> InvariantsCheckResponse:
    """Verify wallet balance >= 0 and balance == SUM(wallet_ledger.amount) across all wallets."""
    return check_all_wallet_invariants(db)


@router.get("/bugs", response_model=TestBugsResponse)
def read_bug_flags() -> TestBugsResponse:
    """Inspect current effective, base-env, and runtime-override states of Phase 11 bug flags."""
    return get_bug_flags_state()


@router.post("/bugs", response_model=TestBugsResponse)
def configure_bug_flags(payload: TestBugsRequest) -> TestBugsResponse:
    """Toggle runtime Phase 11 `BUG_*` overrides or reset them back to base environment defaults."""
    return update_bug_flags_state(payload)
