"""Initial NusaBill schema (14 tables, constraints, indexes, and immutability triggers).

Revision ID: 0001_initial_schema
Revises:
Create Date: 2026-12-09 01:15:00+00:00
"""

from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "0001_initial_schema"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


user_role_enum = postgresql.ENUM(
    "CUSTOMER",
    "CS",
    "ADMIN",
    name="user_role_enum",
    create_type=False,
)
user_status_enum = postgresql.ENUM(
    "ACTIVE",
    "SUSPENDED",
    name="user_status_enum",
    create_type=False,
)
ledger_type_enum = postgresql.ENUM(
    "TOPUP",
    "PURCHASE",
    "REFUND",
    "ADJUSTMENT",
    name="ledger_type_enum",
    create_type=False,
)
ledger_ref_type_enum = postgresql.ENUM(
    "PAYMENT_ATTEMPT",
    "ORDER",
    "REFUND",
    name="ledger_ref_type_enum",
    create_type=False,
)
product_category_enum = postgresql.ENUM(
    "DATA",
    "PULSA",
    "VOUCHER",
    name="product_category_enum",
    create_type=False,
)
discount_type_enum = postgresql.ENUM(
    "PERCENT",
    "FIXED",
    name="discount_type_enum",
    create_type=False,
)
order_status_enum = postgresql.ENUM(
    "DRAFT",
    "PENDING_PAYMENT",
    "PAID",
    "PROCESSING",
    "COMPLETED",
    "CANCELLED",
    "EXPIRED",
    "REFUND_REQUESTED",
    "REFUNDED",
    "REFUND_REJECTED",
    name="order_status_enum",
    create_type=False,
)
payment_purpose_enum = postgresql.ENUM(
    "ORDER",
    "TOPUP",
    name="payment_purpose_enum",
    create_type=False,
)
payment_method_type_enum = postgresql.ENUM(
    "WALLET",
    "VA",
    "QRIS",
    "EWALLET",
    "CARD",
    "OTC",
    "MANUAL",
    "PAYLATER",
    name="payment_method_type_enum",
    create_type=False,
)
payment_provider_enum = postgresql.ENUM(
    "FAKE",
    "MIDTRANS",
    "XENDIT",
    name="payment_provider_enum",
    create_type=False,
)
payment_attempt_status_enum = postgresql.ENUM(
    "PENDING",
    "AUTHORIZED",
    "PAID",
    "FAILED",
    "EXPIRED",
    "CANCELLED",
    "REFUNDED",
    name="payment_attempt_status_enum",
    create_type=False,
)
fee_type_enum = postgresql.ENUM(
    "FLAT",
    "PERCENT",
    "NONE",
    name="fee_type_enum",
    create_type=False,
)
refund_status_enum = postgresql.ENUM(
    "REQUESTED",
    "APPROVED",
    "REJECTED",
    name="refund_status_enum",
    create_type=False,
)
refund_destination_enum = postgresql.ENUM(
    "WALLET",
    "ORIGINAL_METHOD",
    name="refund_destination_enum",
    create_type=False,
)

ALL_ENUMS = [
    user_role_enum,
    user_status_enum,
    ledger_type_enum,
    ledger_ref_type_enum,
    product_category_enum,
    discount_type_enum,
    order_status_enum,
    payment_purpose_enum,
    payment_method_type_enum,
    payment_provider_enum,
    payment_attempt_status_enum,
    fee_type_enum,
    refund_status_enum,
    refund_destination_enum,
]


def upgrade() -> None:
    """Create all 14 NusaBill tables, enum types, constraints, indexes, and triggers."""
    bind = op.get_bind()
    for enum_type in ALL_ENUMS:
        enum_type.create(bind, checkfirst=True)

    # 1. users
    op.create_table(
        "users",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("full_name", sa.String(length=150), nullable=False),
        sa.Column("role", user_role_enum, nullable=False),
        sa.Column("status", user_status_enum, nullable=False),
        sa.Column("failed_login_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("failed_login_count >= 0", name="ck_users_failed_login_non_negative"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_users_email_lower",
        "users",
        [sa.text("lower(email)")],
        unique=True,
    )
    op.create_index("ix_users_role_status", "users", ["role", "status"], unique=False)

    # 2. refresh_tokens
    op.create_table(
        "refresh_tokens",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.String(length=128), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("replaced_by_id", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["replaced_by_id"], ["refresh_tokens.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("token_hash", name="uq_refresh_tokens_token_hash"),
    )
    op.create_index("ix_refresh_tokens_user_id", "refresh_tokens", ["user_id"], unique=False)
    op.create_index(
        "ix_refresh_tokens_expires_at",
        "refresh_tokens",
        ["expires_at"],
        unique=False,
    )

    # 3. wallets
    op.create_table(
        "wallets",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("balance", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("balance >= 0", name="ck_wallets_balance_non_negative"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", name="uq_wallets_user_id"),
    )

    # 4. wallet_ledger (append-only)
    op.create_table(
        "wallet_ledger",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("wallet_id", sa.Uuid(), nullable=False),
        sa.Column("type", ledger_type_enum, nullable=False),
        sa.Column("amount", sa.BigInteger(), nullable=False),
        sa.Column("ref_type", ledger_ref_type_enum, nullable=False),
        sa.Column("ref_id", sa.Uuid(), nullable=False),
        sa.Column("description", sa.String(length=255), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("amount <> 0", name="ck_wallet_ledger_amount_nonzero"),
        sa.CheckConstraint(
            "(type IN ('TOPUP', 'REFUND') AND amount > 0) "
            "OR (type = 'PURCHASE' AND amount < 0) "
            "OR (type = 'ADJUSTMENT' AND amount <> 0)",
            name="ck_wallet_ledger_type_amount_sign",
        ),
        sa.ForeignKeyConstraint(["wallet_id"], ["wallets.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_wallet_ledger_wallet_created_at",
        "wallet_ledger",
        ["wallet_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_wallet_ledger_ref",
        "wallet_ledger",
        ["ref_type", "ref_id"],
        unique=False,
    )

    # 5. products
    op.create_table(
        "products",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("sku", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=150), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("category", product_category_enum, nullable=False),
        sa.Column("price", sa.BigInteger(), nullable=False),
        sa.Column("validity_days", sa.Integer(), nullable=False),
        sa.Column("active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("price > 0", name="ck_products_price_positive"),
        sa.CheckConstraint("validity_days > 0", name="ck_products_validity_days_positive"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("sku", name="uq_products_sku"),
    )
    op.create_index(
        "ix_products_category_active",
        "products",
        ["category", "active"],
        unique=False,
    )

    # 6. promos (PERCENT value in integer basis points 1..10000)
    op.create_table(
        "promos",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("code", sa.String(length=64), nullable=False),
        sa.Column("discount_type", discount_type_enum, nullable=False),
        sa.Column("value", sa.BigInteger(), nullable=False),
        sa.Column("max_discount", sa.BigInteger(), nullable=True),
        sa.Column("min_spend", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("quota", sa.Integer(), nullable=False),
        sa.Column("used", sa.Integer(), server_default="0", nullable=False),
        sa.Column("valid_from", sa.DateTime(timezone=True), nullable=False),
        sa.Column("valid_to", sa.DateTime(timezone=True), nullable=False),
        sa.Column("active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("value > 0", name="ck_promos_value_positive"),
        sa.CheckConstraint(
            "discount_type <> 'PERCENT' OR (value >= 1 AND value <= 10000)",
            name="ck_promos_percent_bps_range",
        ),
        sa.CheckConstraint(
            "max_discount IS NULL OR max_discount > 0",
            name="ck_promos_max_discount_positive",
        ),
        sa.CheckConstraint("min_spend >= 0", name="ck_promos_min_spend_non_negative"),
        sa.CheckConstraint("quota >= 0", name="ck_promos_quota_non_negative"),
        sa.CheckConstraint("used >= 0 AND used <= quota", name="ck_promos_used_within_quota"),
        sa.CheckConstraint("valid_to > valid_from", name="ck_promos_valid_window"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("code", name="uq_promos_code"),
    )
    op.create_index(
        "uq_promos_code_lower",
        "promos",
        [sa.text("lower(code)")],
        unique=True,
    )

    # 7. orders (total = subtotal - discount; fees live on payment_attempts)
    op.create_table(
        "orders",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("status", order_status_enum, nullable=False),
        sa.Column("subtotal", sa.BigInteger(), nullable=False),
        sa.Column("discount", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("total", sa.BigInteger(), nullable=False),
        sa.Column("promo_id", sa.Uuid(), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("idempotency_key", sa.String(length=128), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("subtotal >= 0", name="ck_orders_subtotal_non_negative"),
        sa.CheckConstraint("discount >= 0", name="ck_orders_discount_non_negative"),
        sa.CheckConstraint("discount <= subtotal", name="ck_orders_discount_lte_subtotal"),
        sa.CheckConstraint("total >= 0", name="ck_orders_total_non_negative"),
        sa.CheckConstraint("total = subtotal - discount", name="ck_orders_total_formula"),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["promo_id"], ["promos.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "idempotency_key", name="uq_orders_user_idempotency_key"),
    )
    op.create_index(
        "ix_orders_user_status_created_at",
        "orders",
        ["user_id", "status", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_orders_status_created_at",
        "orders",
        ["status", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_orders_status_expires_at",
        "orders",
        ["status", "expires_at"],
        unique=False,
    )

    # 8. order_items
    op.create_table(
        "order_items",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("qty", sa.Integer(), nullable=False),
        sa.Column("unit_price", sa.BigInteger(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("qty > 0", name="ck_order_items_qty_positive"),
        sa.CheckConstraint("unit_price > 0", name="ck_order_items_unit_price_positive"),
        sa.ForeignKeyConstraint(["order_id"], ["orders.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["product_id"], ["products.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_order_items_order_id", "order_items", ["order_id"], unique=False)

    # 9. payment_method_config (PERCENT fee_value in integer basis points 0..10000)
    op.create_table(
        "payment_method_config",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("method_type", payment_method_type_enum, nullable=False),
        sa.Column("channel", sa.String(length=64), nullable=False),
        sa.Column("active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("min_amount", sa.BigInteger(), nullable=False),
        sa.Column("max_amount", sa.BigInteger(), nullable=False),
        sa.Column("expires_in_seconds", sa.Integer(), nullable=False),
        sa.Column("fee_type", fee_type_enum, nullable=False),
        sa.Column("fee_value", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("min_amount >= 0", name="ck_pmc_min_amount_non_negative"),
        sa.CheckConstraint("max_amount >= min_amount", name="ck_pmc_max_gte_min"),
        sa.CheckConstraint("expires_in_seconds > 0", name="ck_pmc_expires_positive"),
        sa.CheckConstraint("fee_value >= 0", name="ck_pmc_fee_value_non_negative"),
        sa.CheckConstraint(
            "(fee_type = 'NONE' AND fee_value = 0) "
            "OR (fee_type = 'FLAT' AND fee_value >= 0) "
            "OR (fee_type = 'PERCENT' AND fee_value >= 0 AND fee_value <= 10000)",
            name="ck_pmc_fee_value_by_type",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "method_type",
            "channel",
            name="uq_payment_method_config_method_channel",
        ),
    )

    # 10. payment_attempts (amount is gross = principal + fee; paid_amount tracks received cash)
    op.create_table(
        "payment_attempts",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("purpose", payment_purpose_enum, nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=True),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("method_type", payment_method_type_enum, nullable=False),
        sa.Column("channel", sa.String(length=64), nullable=False),
        sa.Column("provider", payment_provider_enum, nullable=False),
        sa.Column("provider_ref", sa.String(length=128), nullable=True),
        sa.Column("amount", sa.BigInteger(), nullable=False),
        sa.Column("fee", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("paid_amount", sa.BigInteger(), nullable=True),
        sa.Column("status", payment_attempt_status_enum, nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("request_payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("response_payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "(purpose = 'ORDER' AND order_id IS NOT NULL) "
            "OR (purpose = 'TOPUP' AND order_id IS NULL)",
            name="ck_payment_attempts_purpose_order_id",
        ),
        sa.CheckConstraint("amount > 0", name="ck_payment_attempts_amount_positive"),
        sa.CheckConstraint("fee >= 0", name="ck_payment_attempts_fee_non_negative"),
        sa.CheckConstraint("amount > fee", name="ck_payment_attempts_amount_gt_fee"),
        sa.CheckConstraint(
            "paid_amount IS NULL OR paid_amount >= 0",
            name="ck_payment_attempts_paid_amount_non_negative",
        ),
        sa.ForeignKeyConstraint(["order_id"], ["orders.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "idempotency_key",
            name="uq_payment_attempts_user_idempotency_key",
        ),
    )
    op.create_index(
        "ix_payment_attempts_order_status",
        "payment_attempts",
        ["order_id", "status"],
        unique=False,
    )
    op.create_index(
        "ix_payment_attempts_user_purpose_paid_at",
        "payment_attempts",
        ["user_id", "purpose", "status", "paid_at"],
        unique=False,
    )
    op.create_index(
        "ix_payment_attempts_provider_ref",
        "payment_attempts",
        ["provider", "provider_ref"],
        unique=False,
    )

    # 11. payment_events (append-only: no DELETE; immutable raw event fields including amount)
    op.create_table(
        "payment_events",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("attempt_id", sa.Uuid(), nullable=True),
        sa.Column("provider", payment_provider_enum, nullable=False),
        sa.Column("provider_event_id", sa.String(length=128), nullable=False),
        sa.Column("event_type", sa.String(length=64), nullable=False),
        sa.Column("amount", sa.BigInteger(), nullable=True),
        sa.Column("raw_payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("signature_valid", sa.Boolean(), nullable=False),
        sa.Column(
            "received_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("processing_result", sa.String(length=128), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "amount IS NULL OR amount >= 0",
            name="ck_payment_events_amount_non_negative",
        ),
        sa.ForeignKeyConstraint(["attempt_id"], ["payment_attempts.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "provider",
            "provider_event_id",
            name="uq_payment_events_provider_event_id",
        ),
    )
    op.create_index("ix_payment_events_attempt_id", "payment_events", ["attempt_id"], unique=False)

    # 12. invoices
    op.create_table(
        "invoices",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("number", sa.String(length=32), nullable=False),
        sa.Column(
            "issued_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["order_id"], ["orders.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("order_id", name="uq_invoices_order_id"),
        sa.UniqueConstraint("number", name="uq_invoices_number"),
    )

    # 13. refunds (one refund per order lifecycle; REFUND_REJECTED is final)
    op.create_table(
        "refunds",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("order_id", sa.Uuid(), nullable=False),
        sa.Column("requested_by", sa.Uuid(), nullable=False),
        sa.Column("amount", sa.BigInteger(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("decision_reason", sa.Text(), nullable=True),
        sa.Column("status", refund_status_enum, nullable=False),
        sa.Column(
            "refund_destination",
            refund_destination_enum,
            server_default="WALLET",
            nullable=False,
        ),
        sa.Column("decided_by", sa.Uuid(), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("amount > 0", name="ck_refunds_amount_positive"),
        sa.CheckConstraint(
            "decided_by IS NULL OR decided_by <> requested_by",
            name="ck_refunds_decider_not_requester",
        ),
        sa.CheckConstraint(
            "(status = 'REQUESTED' AND decided_by IS NULL AND decided_at IS NULL) "
            "OR (status IN ('APPROVED', 'REJECTED') AND decided_by IS NOT NULL AND decided_at IS NOT NULL)",
            name="ck_refunds_decision_consistency",
        ),
        sa.CheckConstraint(
            "status <> 'REJECTED' OR decision_reason IS NOT NULL",
            name="ck_refunds_rejection_reason_required",
        ),
        sa.ForeignKeyConstraint(["decided_by"], ["users.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["order_id"], ["orders.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["requested_by"], ["users.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("order_id", name="uq_refunds_order_id"),
    )
    op.create_index(
        "ix_refunds_status_created_at",
        "refunds",
        ["status", "created_at"],
        unique=False,
    )

    # 14. audit_logs (append-only)
    op.create_table(
        "audit_logs",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("actor_id", sa.Uuid(), nullable=True),
        sa.Column("action", sa.String(length=64), nullable=False),
        sa.Column("entity_type", sa.String(length=64), nullable=False),
        sa.Column("entity_id", sa.String(length=64), nullable=True),
        sa.Column("before_payload", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("after_payload", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["actor_id"], ["users.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_audit_logs_actor_created_at",
        "audit_logs",
        ["actor_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_audit_logs_action_created_at",
        "audit_logs",
        ["action", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_audit_logs_entity",
        "audit_logs",
        ["entity_type", "entity_id"],
        unique=False,
    )

    # Database-level immutability triggers for append-only tables
    op.execute(
        """
        CREATE OR REPLACE FUNCTION prevent_row_mutation()
        RETURNS TRIGGER AS $$
        BEGIN
            RAISE EXCEPTION 'Table % is append-only: % is prohibited', TG_TABLE_NAME, TG_OP
                USING ERRCODE = '55000';
        END;
        $$ LANGUAGE plpgsql;
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_wallet_ledger_immutable
        BEFORE UPDATE OR DELETE ON wallet_ledger
        FOR EACH ROW
        EXECUTE FUNCTION prevent_row_mutation();
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_audit_logs_immutable
        BEFORE UPDATE OR DELETE ON audit_logs
        FOR EACH ROW
        EXECUTE FUNCTION prevent_row_mutation();
        """
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION protect_payment_events_append_only()
        RETURNS TRIGGER AS $$
        BEGIN
            IF TG_OP = 'DELETE' THEN
                RAISE EXCEPTION 'Table payment_events is append-only: DELETE is prohibited'
                    USING ERRCODE = '55000';
            END IF;

            IF NEW.id <> OLD.id
               OR NEW.attempt_id IS DISTINCT FROM OLD.attempt_id
               OR NEW.provider <> OLD.provider
               OR NEW.provider_event_id <> OLD.provider_event_id
               OR NEW.event_type <> OLD.event_type
               OR NEW.amount IS DISTINCT FROM OLD.amount
               OR NEW.raw_payload <> OLD.raw_payload
               OR NEW.signature_valid <> OLD.signature_valid
               OR NEW.received_at <> OLD.received_at
               OR NEW.created_at <> OLD.created_at
            THEN
                RAISE EXCEPTION 'Immutable columns on payment_events cannot be modified'
                    USING ERRCODE = '55000';
            END IF;

            RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_payment_events_append_only
        BEFORE UPDATE OR DELETE ON payment_events
        FOR EACH ROW
        EXECUTE FUNCTION protect_payment_events_append_only();
        """
    )


def downgrade() -> None:
    """Drop triggers, functions, tables, and PostgreSQL enum types cleanly."""
    op.execute("DROP TRIGGER IF EXISTS trg_payment_events_append_only ON payment_events;")
    op.execute("DROP FUNCTION IF EXISTS protect_payment_events_append_only();")
    op.execute("DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;")
    op.execute("DROP TRIGGER IF EXISTS trg_wallet_ledger_immutable ON wallet_ledger;")
    op.execute("DROP FUNCTION IF EXISTS prevent_row_mutation();")

    op.drop_table("audit_logs")
    op.drop_table("refunds")
    op.drop_table("invoices")
    op.drop_table("payment_events")
    op.drop_table("payment_attempts")
    op.drop_table("payment_method_config")
    op.drop_table("order_items")
    op.drop_table("orders")
    op.drop_table("promos")
    op.drop_table("products")
    op.drop_table("wallet_ledger")
    op.drop_table("wallets")
    op.drop_table("refresh_tokens")
    op.drop_table("users")

    bind = op.get_bind()
    for enum_type in reversed(ALL_ENUMS):
        enum_type.drop(bind, checkfirst=True)
