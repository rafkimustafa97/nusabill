"""Test-only observability and determinism endpoints (protected by APP_ENV & X-Test-Secret)."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.deps import require_test_access
from app.core.payment_mode import payment_gateway_state
from app.schemas.order import ExpiryJobResponse
from app.schemas.payment import PaymentModeRequest, PaymentModeResponse
from app.schemas.wallet import InvariantsCheckResponse
from app.services.order_service import run_order_expiry_job
from app.services.wallet_service import check_all_wallet_invariants

router = APIRouter(
    prefix="/test",
    tags=["test-only"],
    dependencies=[Depends(require_test_access)],
)


@router.get("/invariants", response_model=InvariantsCheckResponse)
def get_invariants(db: Session = Depends(get_db)) -> InvariantsCheckResponse:
    """Verify wallet balance >= 0 and balance == SUM(wallet_ledger.amount) across all wallets."""
    return check_all_wallet_invariants(db)


@router.post("/run-expiry", response_model=ExpiryJobResponse)
def trigger_order_expiry(db: Session = Depends(get_db)) -> ExpiryJobResponse:
    """Manually run the 15-minute PENDING_PAYMENT order expiry job using virtual clock."""
    return run_order_expiry_job(db)


@router.post("/payment-mode", response_model=PaymentModeResponse)
def set_fake_payment_mode(payload: PaymentModeRequest) -> PaymentModeResponse:
    """Configure fake payment gateway mode (`success`, `fail`, `timeout`, `delayed-callback`)."""
    updated = payment_gateway_state.set_mode(payload.mode)
    return PaymentModeResponse(mode=updated)
