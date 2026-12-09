"""Test-only observability and determinism endpoints (protected by APP_ENV & X-Test-Secret)."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.deps import require_test_access
from app.schemas.wallet import InvariantsCheckResponse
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
