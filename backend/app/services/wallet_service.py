"""Transactional wallet balance, row-locked debit/credit, top-up, and invariant services."""

from datetime import datetime, timedelta, timezone
import math
import time
import uuid

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.core.bug_flags import BugFlag, is_bug_enabled
from app.core.clock import clock
from app.core.errors import AppError
from app.models.enums import (
    LedgerRefType,
    LedgerType,
    PaymentAttemptStatus,
    PaymentMethodType,
    PaymentProvider,
    PaymentPurpose,
)
from app.models.payment import PaymentAttempt
from app.models.wallet import Wallet, WalletLedger
from app.schemas.wallet import (
    InvariantsCheckResponse,
    LedgerEntryResponse,
    LedgerListResponse,
    TopupResponse,
    WalletInvariantViolation,
)

TOPUP_MIN_AMOUNT = 10_000
TOPUP_MAX_PER_TX = 10_000_000
TOPUP_MAX_DAILY_UTC = 20_000_000
FAKE_INSTANT_TOPUP_CHANNEL = "FAKE_INSTANT_TOPUP"


def _utc_day_bounds(reference_utc: datetime) -> tuple[datetime, datetime]:
    """Return [start_of_day_utc, next_day_utc) for a UTC timestamp."""
    utc_dt = reference_utc.astimezone(timezone.utc)
    start = datetime(utc_dt.year, utc_dt.month, utc_dt.day, tzinfo=timezone.utc)
    return start, start + timedelta(days=1)


def ensure_user_wallet(db: Session, user_id: uuid.UUID) -> Wallet:
    """Return user's wallet, creating a zero-balance row race-safely if missing."""
    wallet = db.scalar(select(Wallet).where(Wallet.user_id == user_id))
    if wallet is not None:
        return wallet

    now = clock.now()
    stmt = (
        pg_insert(Wallet)
        .values(
            id=uuid.uuid4(),
            user_id=user_id,
            balance=0,
            created_at=now,
            updated_at=now,
        )
        .on_conflict_do_nothing(index_elements=[Wallet.user_id])
    )
    db.execute(stmt)
    db.flush()

    wallet = db.scalar(select(Wallet).where(Wallet.user_id == user_id))
    if wallet is None:
        raise AppError(
            code="NOT_FOUND",
            message="Wallet could not be initialized.",
            status_code=404,
        )
    return wallet


def lock_user_wallet(db: Session, user_id: uuid.UUID) -> Wallet:
    """Acquire a PostgreSQL row-level lock (`SELECT ... FOR UPDATE`) on user's wallet."""
    ensure_user_wallet(db, user_id)
    wallet = db.scalar(
        select(Wallet)
        .where(Wallet.user_id == user_id)
        .with_for_update()
    )
    if wallet is None:
        raise AppError(
            code="NOT_FOUND",
            message="Wallet not found.",
            status_code=404,
        )
    return wallet


def credit_wallet_in_tx(
    db: Session,
    *,
    user_id: uuid.UUID,
    amount: int,
    ledger_type: LedgerType,
    ref_type: LedgerRefType,
    ref_id: uuid.UUID,
    description: str | None = None,
    now: datetime | None = None,
) -> tuple[Wallet, WalletLedger]:
    """Credit positive `amount` to user's locked wallet and insert ledger row in current tx.

    Caller commits the surrounding transaction so multi-table updates remain atomic.
    """
    if amount <= 0:
        raise ValueError("credit_wallet_in_tx requires positive integer amount.")
    if ledger_type == LedgerType.PURCHASE:
        raise ValueError("PURCHASE ledger entries cannot be positive credits.")

    ts = now or clock.now()
    wallet = lock_user_wallet(db, user_id)
    wallet.balance += amount
    wallet.updated_at = ts

    entry = WalletLedger(
        wallet_id=wallet.id,
        type=ledger_type,
        amount=amount,
        ref_type=ref_type,
        ref_id=ref_id,
        description=description,
        created_at=ts,
    )
    db.add(entry)
    db.flush()
    return wallet, entry


def debit_wallet_in_tx(
    db: Session,
    *,
    user_id: uuid.UUID,
    amount: int,
    ledger_type: LedgerType = LedgerType.PURCHASE,
    ref_type: LedgerRefType = LedgerRefType.ORDER,
    ref_id: uuid.UUID,
    description: str | None = None,
    now: datetime | None = None,
) -> tuple[Wallet, WalletLedger]:
    """Lock user's wallet (`SELECT ... FOR UPDATE`), verify funds, and debit atomically (BR-01).

    Raises 409 INSUFFICIENT_BALANCE without modifying balance or ledger if funds are short.
    Caller commits the surrounding transaction.
    """
    if amount <= 0:
        raise ValueError("debit_wallet_in_tx requires positive integer debit amount.")
    if ledger_type not in (LedgerType.PURCHASE, LedgerType.ADJUSTMENT):
        raise ValueError("Debit ledger type must be PURCHASE or ADJUSTMENT.")

    ts = now or clock.now()
    # BUG_INJECTION: BUG_NEGATIVE_BALANCE — debit without row lock or balance check (violates BR-01 & BR-09)
    if is_bug_enabled(BugFlag.BUG_NEGATIVE_BALANCE):
        wallet = ensure_user_wallet(db, user_id)
        unlocked_balance = int(wallet.balance)
        time.sleep(0.02)
        wallet.balance = max(0, unlocked_balance - amount)
    else:
        wallet = lock_user_wallet(db, user_id)
        if wallet.balance < amount:
            raise AppError(
                code="INSUFFICIENT_BALANCE",
                message="Insufficient wallet balance.",
                status_code=409,
                details={
                    "available_balance": wallet.balance,
                    "required_amount": amount,
                },
            )
        wallet.balance -= amount
    wallet.updated_at = ts

    entry = WalletLedger(
        wallet_id=wallet.id,
        type=ledger_type,
        amount=-amount,
        ref_type=ref_type,
        ref_id=ref_id,
        description=description,
        created_at=ts,
    )
    db.add(entry)
    db.flush()
    return wallet, entry


def get_customer_wallet(db: Session, user_id: uuid.UUID) -> Wallet:
    """Return customer's wallet (initializing zero-balance row if absent)."""
    wallet = ensure_user_wallet(db, user_id)
    db.commit()
    db.refresh(wallet)
    return wallet


def list_customer_ledger(
    db: Session,
    user_id: uuid.UUID,
    *,
    ledger_type: LedgerType | None = None,
    page: int = 1,
    page_size: int = 20,
) -> LedgerListResponse:
    """Return deterministically paginated ledger rows (`created_at DESC, id DESC`)."""
    if page < 1:
        raise AppError(
            code="VALIDATION_ERROR",
            message="page must be greater than or equal to 1.",
            status_code=422,
            details={"field": "page"},
        )
    if page_size < 1 or page_size > 100:
        raise AppError(
            code="VALIDATION_ERROR",
            message="page_size must be between 1 and 100.",
            status_code=422,
            details={"field": "page_size"},
        )

    wallet = ensure_user_wallet(db, user_id)
    db.commit()

    filters = [WalletLedger.wallet_id == wallet.id]
    if ledger_type is not None:
        filters.append(WalletLedger.type == ledger_type)

    total = int(
        db.scalar(select(func.count(WalletLedger.id)).where(*filters)) or 0
    )
    total_pages = math.ceil(total / page_size) if total > 0 else 0

    rows = list(
        db.scalars(
            select(WalletLedger)
            .where(*filters)
            .order_by(WalletLedger.created_at.desc(), WalletLedger.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
    )

    return LedgerListResponse(
        items=[LedgerEntryResponse.model_validate(row) for row in rows],
        page=page,
        page_size=page_size,
        total=total,
        total_pages=total_pages,
    )


def topup_wallet_instant(
    db: Session,
    *,
    user_id: uuid.UUID,
    amount: int,
    idempotency_key: str | None = None,
) -> TopupResponse:
    """Execute Phase 4 instant stub top-up atomically with per-tx & daily UTC cap checks."""
    resolved_key = (
        idempotency_key.strip()
        if idempotency_key is not None and idempotency_key.strip()
        else f"topup-{uuid.uuid4()}"
    )
    if len(resolved_key) > 128:
        raise AppError(
            code="VALIDATION_ERROR",
            message="Idempotency-Key must not exceed 128 characters.",
            status_code=422,
            details={"field": "Idempotency-Key"},
        )

    # Lock user's wallet FIRST to serialize concurrent top-ups (protects daily cap & idempotency)
    wallet = lock_user_wallet(db, user_id)

    # BR-02: Check existing idempotent attempt for this user
    existing_attempt = db.scalar(
        select(PaymentAttempt).where(
            PaymentAttempt.user_id == user_id,
            PaymentAttempt.idempotency_key == resolved_key,
        )
    )
    if existing_attempt is not None:
        req_amount = existing_attempt.request_payload.get("amount")
        if existing_attempt.purpose != PaymentPurpose.TOPUP or req_amount != amount:
            raise AppError(
                code="IDEMPOTENCY_CONFLICT",
                message="Idempotency-Key was already used with a different request payload.",
                status_code=409,
                details={"idempotency_key": resolved_key},
            )
        existing_ledger = db.scalar(
            select(WalletLedger).where(
                WalletLedger.wallet_id == wallet.id,
                WalletLedger.ref_type == LedgerRefType.PAYMENT_ATTEMPT,
                WalletLedger.ref_id == existing_attempt.id,
            )
        )
        assert existing_ledger is not None
        assert existing_attempt.paid_at is not None
        return TopupResponse(
            attempt_id=existing_attempt.id,
            status=existing_attempt.status,
            amount=existing_attempt.amount,
            fee=existing_attempt.fee,
            wallet_balance=wallet.balance,
            ledger_entry_id=existing_ledger.id,
            paid_at=existing_attempt.paid_at,
        )

    if amount < TOPUP_MIN_AMOUNT or amount > TOPUP_MAX_PER_TX:
        raise AppError(
            code="PAYMENT_AMOUNT_OUT_OF_RANGE",
            message=(
                f"Top-up amount must be between Rp{TOPUP_MIN_AMOUNT:,} "
                f"and Rp{TOPUP_MAX_PER_TX:,} per transaction."
            ),
            status_code=422,
            details={
                "amount": amount,
                "min_amount": TOPUP_MIN_AMOUNT,
                "max_amount": TOPUP_MAX_PER_TX,
            },
        )

    now = clock.now()
    day_start, day_end = _utc_day_bounds(now)

    # BR-18: Sum today's PAID top-up principal (amount - fee) in UTC under the wallet lock
    daily_paid_principal = int(
        db.scalar(
            select(
                func.coalesce(
                    func.sum(PaymentAttempt.amount - PaymentAttempt.fee),
                    0,
                )
            ).where(
                PaymentAttempt.user_id == user_id,
                PaymentAttempt.purpose == PaymentPurpose.TOPUP,
                PaymentAttempt.status == PaymentAttemptStatus.PAID,
                PaymentAttempt.paid_at >= day_start,
                PaymentAttempt.paid_at < day_end,
            )
        )
        or 0
    )

    if daily_paid_principal + amount > TOPUP_MAX_DAILY_UTC:
        raise AppError(
            code="PAYMENT_AMOUNT_OUT_OF_RANGE",
            message="Daily top-up limit of Rp20,000,000 (UTC) exceeded.",
            status_code=422,
            details={
                "amount": amount,
                "daily_used": daily_paid_principal,
                "daily_limit": TOPUP_MAX_DAILY_UTC,
            },
        )

    attempt = PaymentAttempt(
        purpose=PaymentPurpose.TOPUP,
        order_id=None,
        user_id=user_id,
        method_type=PaymentMethodType.VA,
        channel=FAKE_INSTANT_TOPUP_CHANNEL,
        provider=PaymentProvider.FAKE,
        provider_ref=f"FAKE-TOPUP-{uuid.uuid4().hex[:12].upper()}",
        amount=amount,
        fee=0,
        paid_amount=amount,
        status=PaymentAttemptStatus.PAID,
        expires_at=None,
        paid_at=now,
        idempotency_key=resolved_key,
        request_payload={"amount": amount},
        response_payload={"mode": "instant_stub", "credited_amount": amount},
        created_at=now,
        updated_at=now,
    )
    db.add(attempt)
    db.flush()

    wallet, ledger_entry = credit_wallet_in_tx(
        db,
        user_id=user_id,
        amount=amount,
        ledger_type=LedgerType.TOPUP,
        ref_type=LedgerRefType.PAYMENT_ATTEMPT,
        ref_id=attempt.id,
        description=f"Instant top-up via {FAKE_INSTANT_TOPUP_CHANNEL}",
        now=now,
    )

    db.commit()
    return TopupResponse(
        attempt_id=attempt.id,
        status=attempt.status,
        amount=attempt.amount,
        fee=attempt.fee,
        wallet_balance=wallet.balance,
        ledger_entry_id=ledger_entry.id,
        paid_at=now,
    )


def assert_wallet_invariant(db: Session, wallet_id: uuid.UUID) -> None:
    """Assert BR-01 & BR-09 for a single wallet: balance >= 0 and balance == SUM(ledger.amount)."""
    wallet = db.get(Wallet, wallet_id)
    if wallet is None:
        raise AssertionError(f"Wallet {wallet_id} does not exist.")

    ledger_sum = int(
        db.scalar(
            select(func.coalesce(func.sum(WalletLedger.amount), 0)).where(
                WalletLedger.wallet_id == wallet_id
            )
        )
        or 0
    )

    if wallet.balance < 0:
        raise AssertionError(
            f"Wallet {wallet_id} has negative balance: {wallet.balance}"
        )

    if wallet.balance != ledger_sum:
        raise AssertionError(
            f"Wallet {wallet_id} invariant violated: balance={wallet.balance} != ledger_sum={ledger_sum}"
        )


def check_all_wallet_invariants(db: Session) -> InvariantsCheckResponse:
    """Inspect all wallets in the database and return any BR-01 / BR-09 invariant violations."""
    stmt = (
        select(
            Wallet.id,
            Wallet.user_id,
            Wallet.balance,
            func.coalesce(func.sum(WalletLedger.amount), 0).label("ledger_sum"),
        )
        .outerjoin(WalletLedger, WalletLedger.wallet_id == Wallet.id)
        .group_by(Wallet.id, Wallet.user_id, Wallet.balance)
        .order_by(Wallet.created_at.asc())
    )
    rows = db.execute(stmt).all()

    violations: list[WalletInvariantViolation] = []
    for row in rows:
        balance = int(row.balance)
        ledger_sum = int(row.ledger_sum)
        reasons: list[str] = []
        if balance < 0:
            reasons.append("balance_negative")
        if balance != ledger_sum:
            reasons.append("balance_ledger_mismatch")
        if reasons:
            violations.append(
                WalletInvariantViolation(
                    wallet_id=row.id,
                    user_id=row.user_id,
                    wallet_balance=balance,
                    ledger_sum=ledger_sum,
                    reason=",".join(reasons),
                )
            )

    return InvariantsCheckResponse(
        ok=len(violations) == 0,
        checked_wallets=len(rows),
        violations=violations,
    )
