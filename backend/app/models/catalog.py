"""Catalog product and promotional voucher ORM models."""

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Enum as SAEnum,
    Index,
    Integer,
    String,
    Text,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.models.enums import DiscountType, ProductCategory
from app.models.mixins import TimestampMixin, UUIDPrimaryKeyMixin


class Product(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Digital product item (DATA, PULSA, or VOUCHER) priced in integer Rupiah."""

    __tablename__ = "products"
    __table_args__ = (
        CheckConstraint("price > 0", name="ck_products_price_positive"),
        CheckConstraint("validity_days > 0", name="ck_products_validity_days_positive"),
        Index("ix_products_category_active", "category", "active"),
    )

    sku: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    category: Mapped[ProductCategory] = mapped_column(
        SAEnum(ProductCategory, name="product_category_enum", native_enum=True),
        nullable=False,
    )
    price: Mapped[int] = mapped_column(BigInteger, nullable=False)
    validity_days: Mapped[int] = mapped_column(Integer, nullable=False)
    active: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true",
    )


class Promo(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Promotional discount code.

    For PERCENT promos, `value` is stored in integer basis points (1..10000),
    e.g., 1000 = 10.00%, computed via floor(subtotal * value / 10000).
    For FIXED promos, `value` is stored in integer Rupiah (> 0).
    """

    __tablename__ = "promos"
    __table_args__ = (
        CheckConstraint("value > 0", name="ck_promos_value_positive"),
        CheckConstraint(
            "discount_type <> 'PERCENT' OR (value >= 1 AND value <= 10000)",
            name="ck_promos_percent_bps_range",
        ),
        CheckConstraint(
            "max_discount IS NULL OR max_discount > 0",
            name="ck_promos_max_discount_positive",
        ),
        CheckConstraint("min_spend >= 0", name="ck_promos_min_spend_non_negative"),
        CheckConstraint("quota >= 0", name="ck_promos_quota_non_negative"),
        CheckConstraint(
            "used >= 0 AND used <= quota",
            name="ck_promos_used_within_quota",
        ),
        CheckConstraint("valid_to > valid_from", name="ck_promos_valid_window"),
    )

    code: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    discount_type: Mapped[DiscountType] = mapped_column(
        SAEnum(DiscountType, name="discount_type_enum", native_enum=True),
        nullable=False,
    )
    value: Mapped[int] = mapped_column(BigInteger, nullable=False)
    max_discount: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    min_spend: Mapped[int] = mapped_column(
        BigInteger,
        nullable=False,
        default=0,
        server_default="0",
    )
    quota: Mapped[int] = mapped_column(Integer, nullable=False)
    used: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default="0",
    )
    valid_from: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    valid_to: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    active: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true",
    )


Index("uq_promos_code_lower", func.lower(Promo.__table__.c.code), unique=True)
