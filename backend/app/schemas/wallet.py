"""Pydantic v2 schemas for wallet balance, ledger pagination, top-up, and invariant checks."""

from datetime import datetime
import uuid

from pydantic import BaseModel, ConfigDict, Field, StrictInt

from app.models.enums import LedgerRefType, LedgerType, PaymentAttemptStatus


class WalletResponse(BaseModel):
    """Current wallet state for GET /me/wallet."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    user_id: uuid.UUID
    balance: int
    created_at: datetime
    updated_at: datetime


class LedgerEntryResponse(BaseModel):
    """Single immutable wallet ledger row."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    wallet_id: uuid.UUID
    type: LedgerType
    amount: int
    ref_type: LedgerRefType
    ref_id: uuid.UUID
    description: str | None
    created_at: datetime


class LedgerListResponse(BaseModel):
    """Paginated wallet ledger movements for GET /me/ledger."""

    items: list[LedgerEntryResponse]
    page: int
    page_size: int
    total: int
    total_pages: int


class TopupRequest(BaseModel):
    """Payload for POST /wallet/topup (range checked in service for PAYMENT_AMOUNT_OUT_OF_RANGE)."""

    model_config = ConfigDict(extra="forbid")

    amount: StrictInt = Field(..., description="Top-up principal in integer Rupiah")


class TopupResponse(BaseModel):
    """Result of an instant stub top-up transaction."""

    attempt_id: uuid.UUID
    status: PaymentAttemptStatus
    amount: int
    fee: int
    wallet_balance: int
    ledger_entry_id: uuid.UUID
    paid_at: datetime


class WalletInvariantViolation(BaseModel):
    """Diagnostic record when a wallet violates balance == SUM(ledger) or balance < 0."""

    wallet_id: uuid.UUID
    user_id: uuid.UUID
    wallet_balance: int
    ledger_sum: int
    reason: str


class InvariantsCheckResponse(BaseModel):
    """Response payload for GET /test/invariants."""

    ok: bool
    checked_wallets: int
    violations: list[WalletInvariantViolation]
