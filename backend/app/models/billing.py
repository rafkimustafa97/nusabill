"""Invoice, refund, and append-only audit log ORM models."""

from datetime import datetime
from typing import Any
import uuid

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    Enum as SAEnum,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base
from app.models.enums import RefundDestination, RefundStatus
from app.models.mixins import CreatedAtMixin, TimestampMixin, UUIDPrimaryKeyMixin, utc_now
from app.models.payment import JSONBType


class Invoice(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Sequential tax/billing invoice generated once an order becomes PAID."""

    __tablename__ = "invoices"

    order_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("orders.id", ondelete="RESTRICT"),
        nullable=False,
        unique=True,
    )
    number: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        unique=True,
    )
    issued_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        server_default=func.now(),
    )

    order: Mapped["Order"] = relationship("Order", back_populates="invoice")


class Refund(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Single lifecycle refund record per order (`REFUND_REJECTED` is final, ADR-004)."""

    __tablename__ = "refunds"
    __table_args__ = (
        UniqueConstraint("order_id", name="uq_refunds_order_id"),
        CheckConstraint("amount > 0", name="ck_refunds_amount_positive"),
        CheckConstraint(
            "decided_by IS NULL OR decided_by <> requested_by",
            name="ck_refunds_decider_not_requester",
        ),
        CheckConstraint(
            "(status = 'REQUESTED' AND decided_by IS NULL AND decided_at IS NULL) "
            "OR (status IN ('APPROVED', 'REJECTED') AND decided_by IS NOT NULL AND decided_at IS NOT NULL)",
            name="ck_refunds_decision_consistency",
        ),
        CheckConstraint(
            "status <> 'REJECTED' OR decision_reason IS NOT NULL",
            name="ck_refunds_rejection_reason_required",
        ),
        Index("ix_refunds_status_created_at", "status", "created_at"),
    )

    order_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("orders.id", ondelete="RESTRICT"),
        nullable=False,
    )
    requested_by: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    amount: Mapped[int] = mapped_column(BigInteger, nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    decision_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[RefundStatus] = mapped_column(
        SAEnum(RefundStatus, name="refund_status_enum", native_enum=True),
        nullable=False,
        default=RefundStatus.REQUESTED,
    )
    refund_destination: Mapped[RefundDestination] = mapped_column(
        SAEnum(RefundDestination, name="refund_destination_enum", native_enum=True),
        nullable=False,
        default=RefundDestination.WALLET,
        server_default=RefundDestination.WALLET.value,
    )
    decided_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=True,
    )
    decided_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    order: Mapped["Order"] = relationship("Order", back_populates="refunds")


class AuditLog(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    """Immutable append-only audit trail (DB trigger rejects UPDATE and DELETE)."""

    __tablename__ = "audit_logs"
    __table_args__ = (
        Index("ix_audit_logs_actor_created_at", "actor_id", "created_at"),
        Index("ix_audit_logs_action_created_at", "action", "created_at"),
        Index("ix_audit_logs_entity", "entity_type", "entity_id"),
    )

    actor_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=True,
    )
    action: Mapped[str] = mapped_column(String(64), nullable=False)
    entity_type: Mapped[str] = mapped_column(String(64), nullable=False)
    entity_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    before_payload: Mapped[dict[str, Any] | None] = mapped_column(
        JSONBType,
        nullable=True,
    )
    after_payload: Mapped[dict[str, Any] | None] = mapped_column(
        JSONBType,
        nullable=True,
    )
