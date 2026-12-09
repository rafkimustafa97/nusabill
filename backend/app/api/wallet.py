"""Customer wallet balance, ledger history, and instant top-up API endpoints."""

from fastapi import APIRouter, Depends, Header, Query
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.deps import require_role
from app.models.enums import LedgerType, UserRole
from app.models.user import User
from app.models.wallet import Wallet
from app.schemas.wallet import (
    LedgerListResponse,
    TopupRequest,
    TopupResponse,
    WalletResponse,
)
from app.services.wallet_service import (
    get_customer_wallet,
    list_customer_ledger,
    topup_wallet_instant,
)

router = APIRouter(tags=["wallet"])


@router.get("/me/wallet", response_model=WalletResponse)
def get_my_wallet(
    current_user: User = Depends(require_role(UserRole.CUSTOMER)),
    db: Session = Depends(get_db),
) -> Wallet:
    """Return the authenticated customer's wallet balance."""
    return get_customer_wallet(db, current_user.id)


@router.get("/me/ledger", response_model=LedgerListResponse)
def get_my_ledger(
    type: LedgerType | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    current_user: User = Depends(require_role(UserRole.CUSTOMER)),
    db: Session = Depends(get_db),
) -> LedgerListResponse:
    """Return paginated immutable ledger history for the authenticated customer."""
    return list_customer_ledger(
        db,
        current_user.id,
        ledger_type=type,
        page=page,
        page_size=page_size,
    )


@router.post("/wallet/topup", response_model=TopupResponse)
def topup_my_wallet(
    payload: TopupRequest,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    current_user: User = Depends(require_role(UserRole.CUSTOMER)),
    db: Session = Depends(get_db),
) -> TopupResponse:
    """Credit customer's wallet via Phase 4 instant fake top-up stub."""
    return topup_wallet_instant(
        db,
        user_id=current_user.id,
        amount=payload.amount,
        idempotency_key=idempotency_key,
    )
