"""Payment method config, payment attempts, and append-only payment events ORM models."""

from datetime import datetime
from typing import Any
import uuid

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Enum as SAEnum,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base
from app.models.enums import (
    FeeType,
    PaymentAttemptStatus,
    PaymentMethodType,
    PaymentProvider,
    PaymentPurpose,
)
from app.models.mixins import CreatedAtMixin, TimestampMixin, UUIDPrimaryKeyMixin, utc_now

JSONBType = JSON().with_variant(JSONB(), "postgresql")


class PaymentMethodConfig(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Per-channel limits, expiry window, and fee configuration.

    Fee unit semantics (ADR-002):
    - NONE: fee_value = 0
    - FLAT: fee_value in integer Rupiah (>= 0)
    - PERCENT: fee_value in integer basis points (0..10000, where 70 = 0.70%),
      calculated via floor(principal_amount * fee_value / 10000).
    """

    __tablename__ = "payment_method_config"
    __table_args__ = (
        UniqueConstraint(
            "method_type",
            "channel",
            name="uq_payment_method_config_method_channel",
        ),
        CheckConstraint("min_amount >= 0", name="ck_pmc_min_amount_non_negative"),
        CheckConstraint("max_amount >= min_amount", name="ck_pmc_max_gte_min"),
        CheckConstraint("expires_in_seconds > 0", name="ck_pmc_expires_positive"),
        CheckConstraint("fee_value >= 0", name="ck_pmc_fee_value_non_negative"),
        CheckConstraint(
            "(fee_type = 'NONE' AND fee_value = 0) "
            "OR (fee_type = 'FLAT' AND fee_value >= 0) "
            "OR (fee_type = 'PERCENT' AND fee_value >= 0 AND fee_value <= 10000)",
            name="ck_pmc_fee_value_by_type",
        ),
    )

    method_type: Mapped[PaymentMethodType] = mapped_column(
        SAEnum(PaymentMethodType, name="payment_method_type_enum", native_enum=True),
        nullable=False,
    )
    channel: Mapped[str] = mapped_column(String(64), nullable=False)
    active: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true",
    )
    min_amount: Mapped[int] = mapped_column(BigInteger, nullable=False)
    max_amount: Mapped[int] = mapped_column(BigInteger, nullable=False)
    expires_in_seconds: Mapped[int] = mapped_column(Integer, nullable=False)
    fee_type: Mapped[FeeType] = mapped_column(
        SAEnum(FeeType, name="fee_type_enum", native_enum=True),
        nullable=False,
        default=FeeType.NONE,
    )
    fee_value: Mapped[int] = mapped_column(
        BigInteger,
        nullable=False,
        default=0,
        server_default="0",
    )


class PaymentAttempt(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Individual payment execution attempt for an ORDER or wallet TOPUP.

    `amount` is the gross payable amount (`principal + fee`, with `amount > fee`),
    so `amount - fee` represents the net contribution toward `orders.total` or
    wallet top-up principal (ADR-004). `paid_amount` stores the actual funds received.
    """

    __tablename__ = "payment_attempts"
    __table_args__ = (
        CheckConstraint(
            "(purpose = 'ORDER' AND order_id IS NOT NULL) "
            "OR (purpose = 'TOPUP' AND order_id IS NULL)",
            name="ck_payment_attempts_purpose_order_id",
        ),
        CheckConstraint("amount > 0", name="ck_payment_attempts_amount_positive"),
        CheckConstraint("fee >= 0", name="ck_payment_attempts_fee_non_negative"),
        CheckConstraint("amount > fee", name="ck_payment_attempts_amount_gt_fee"),
        CheckConstraint(
            "paid_amount IS NULL OR paid_amount >= 0",
            name="ck_payment_attempts_paid_amount_non_negative",
        ),
        UniqueConstraint(
            "user_id",
            "idempotency_key",
            name="uq_payment_attempts_user_idempotency_key",
        ),
        Index("ix_payment_attempts_order_status", "order_id", "status"),
        Index("ix_payment_attempts_user_purpose_paid_at", "user_id", "purpose", "status", "paid_at"),
        Index("ix_payment_attempts_provider_ref", "provider", "provider_ref"),
    )

    purpose: Mapped[PaymentPurpose] = mapped_column(
        SAEnum(PaymentPurpose, name="payment_purpose_enum", native_enum=True),
        nullable=False,
    )
    order_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("orders.id", ondelete="RESTRICT"),
        nullable=True,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )
    method_type: Mapped[PaymentMethodType] = mapped_column(
        SAEnum(PaymentMethodType, name="payment_method_type_enum", native_enum=True),
        nullable=False,
    )
    channel: Mapped[str] = mapped_column(String(64), nullable=False)
    provider: Mapped[PaymentProvider] = mapped_column(
        SAEnum(PaymentProvider, name="payment_provider_enum", native_enum=True),
        nullable=False,
        default=PaymentProvider.FAKE,
    )
    provider_ref: Mapped[str | None] = mapped_column(String(128), nullable=True)
    amount: Mapped[int] = mapped_column(BigInteger, nullable=False)
    fee: Mapped[int] = mapped_column(
        BigInteger,
        nullable=False,
        default=0,
        server_default="0",
    )
    paid_amount: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    status: Mapped[PaymentAttemptStatus] = mapped_column(
        SAEnum(PaymentAttemptStatus, name="payment_attempt_status_enum", native_enum=True),
        nullable=False,
        default=PaymentAttemptStatus.PENDING,
    )
    expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    paid_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False)
    request_payload: Mapped[dict[str, Any]] = mapped_column(
        JSONBType,
        nullable=False,
        default=dict,
    )
    response_payload: Mapped[dict[str, Any]] = mapped_column(
        JSONBType,
        nullable=False,
        default=dict,
    )

    order: Mapped["Order | None"] = relationship("Order", back_populates="payment_attempts")
    events: Mapped[list["PaymentEvent"]] = relationship(
        "PaymentEvent",
        back_populates="attempt",
    )


class PaymentEvent(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    """Append-only log of incoming gateway/webhook events (ADR-003)."""

    __tablename__ = "payment_events"
    __table_args__ = (
        CheckConstraint(
            "amount IS NULL OR amount >= 0",
            name="ck_payment_events_amount_non_negative",
        ),
        UniqueConstraint(
            "provider",
            "provider_event_id",
            name="uq_payment_events_provider_event_id",
        ),
        Index("ix_payment_events_attempt_id", "attempt_id"),
    )

    attempt_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("payment_attempts.id", ondelete="RESTRICT"),
        nullable=True,
    )
    provider: Mapped[PaymentProvider] = mapped_column(
        SAEnum(PaymentProvider, name="payment_provider_enum", native_enum=True),
        nullable=False,
    )
    provider_event_id: Mapped[str] = mapped_column(String(128), nullable=False)
    event_type: Mapped[str] = mapped_column(String(64), nullable=False)
    amount: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    raw_payload: Mapped[dict[str, Any]] = mapped_column(JSONBType, nullable=False)
    signature_valid: Mapped[bool] = mapped_column(Boolean, nullable=False)
    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        server_default=func.now(),
    )
    processed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    processing_result: Mapped[str | None] = mapped_column(String(128), nullable=True)

    attempt: Mapped["PaymentAttempt | None"] = relationship(
        "PaymentAttempt",
        back_populates="events",
    )
