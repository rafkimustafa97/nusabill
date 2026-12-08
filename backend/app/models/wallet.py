"""Wallet and append-only wallet ledger ORM models."""

import uuid

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Enum as SAEnum,
    ForeignKey,
    Index,
    String,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base
from app.models.enums import LedgerRefType, LedgerType
from app.models.mixins import CreatedAtMixin, TimestampMixin, UUIDPrimaryKeyMixin


class Wallet(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """User Rupiah wallet whose balance equals SUM(wallet_ledger.amount)."""

    __tablename__ = "wallets"
    __table_args__ = (
        CheckConstraint("balance >= 0", name="ck_wallets_balance_non_negative"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
        unique=True,
    )
    balance: Mapped[int] = mapped_column(
        BigInteger,
        nullable=False,
        default=0,
        server_default="0",
    )

    user: Mapped["User"] = relationship("User", back_populates="wallet")
    ledger_entries: Mapped[list["WalletLedger"]] = relationship(
        "WalletLedger",
        back_populates="wallet",
    )


class WalletLedger(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    """Immutable ledger of all wallet credits (+) and debits (-)."""

    __tablename__ = "wallet_ledger"
    __table_args__ = (
        CheckConstraint("amount <> 0", name="ck_wallet_ledger_amount_nonzero"),
        CheckConstraint(
            "(type IN ('TOPUP', 'REFUND') AND amount > 0) "
            "OR (type = 'PURCHASE' AND amount < 0) "
            "OR (type = 'ADJUSTMENT' AND amount <> 0)",
            name="ck_wallet_ledger_type_amount_sign",
        ),
        Index("ix_wallet_ledger_wallet_created_at", "wallet_id", "created_at"),
        Index("ix_wallet_ledger_ref", "ref_type", "ref_id"),
    )

    wallet_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("wallets.id", ondelete="RESTRICT"),
        nullable=False,
    )
    type: Mapped[LedgerType] = mapped_column(
        SAEnum(LedgerType, name="ledger_type_enum", native_enum=True),
        nullable=False,
    )
    amount: Mapped[int] = mapped_column(BigInteger, nullable=False)
    ref_type: Mapped[LedgerRefType] = mapped_column(
        SAEnum(LedgerRefType, name="ledger_ref_type_enum", native_enum=True),
        nullable=False,
    )
    ref_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    description: Mapped[str | None] = mapped_column(String(255), nullable=True)

    wallet: Mapped["Wallet"] = relationship("Wallet", back_populates="ledger_entries")
