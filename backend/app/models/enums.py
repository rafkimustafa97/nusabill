"""Domain enumerations for NusaBill database models (aligned with docs/SPEC.md & DECISIONS.md)."""

from enum import StrEnum


class UserRole(StrEnum):
    """Supported RBAC user roles."""

    CUSTOMER = "CUSTOMER"
    CS = "CS"
    ADMIN = "ADMIN"


class UserStatus(StrEnum):
    """Lifecycle status of a user account."""

    ACTIVE = "ACTIVE"
    SUSPENDED = "SUSPENDED"


class LedgerType(StrEnum):
    """Classification of wallet ledger movements."""

    TOPUP = "TOPUP"
    PURCHASE = "PURCHASE"
    REFUND = "REFUND"
    ADJUSTMENT = "ADJUSTMENT"


class LedgerRefType(StrEnum):
    """Entity reference type linked to a wallet ledger entry (ADR-004)."""

    PAYMENT_ATTEMPT = "PAYMENT_ATTEMPT"
    ORDER = "ORDER"
    REFUND = "REFUND"


class ProductCategory(StrEnum):
    """Supported digital catalog product categories."""

    DATA = "DATA"
    PULSA = "PULSA"
    VOUCHER = "VOUCHER"


class DiscountType(StrEnum):
    """Promo calculation mode (PERCENT uses integer basis points 1..10000)."""

    PERCENT = "PERCENT"
    FIXED = "FIXED"


class OrderStatus(StrEnum):
    """Explicit order state machine statuses from docs/SPEC.md section 3."""

    DRAFT = "DRAFT"
    PENDING_PAYMENT = "PENDING_PAYMENT"
    PAID = "PAID"
    PROCESSING = "PROCESSING"
    COMPLETED = "COMPLETED"
    CANCELLED = "CANCELLED"
    EXPIRED = "EXPIRED"
    REFUND_REQUESTED = "REFUND_REQUESTED"
    REFUNDED = "REFUNDED"
    REFUND_REJECTED = "REFUND_REJECTED"


class PaymentPurpose(StrEnum):
    """Business intent of a payment attempt."""

    ORDER = "ORDER"
    TOPUP = "TOPUP"


class PaymentMethodType(StrEnum):
    """Supported payment flow categories."""

    WALLET = "WALLET"
    VA = "VA"
    QRIS = "QRIS"
    EWALLET = "EWALLET"
    CARD = "CARD"
    OTC = "OTC"
    MANUAL = "MANUAL"
    PAYLATER = "PAYLATER"


class PaymentProvider(StrEnum):
    """Payment gateway provider identifier."""

    FAKE = "FAKE"
    MIDTRANS = "MIDTRANS"
    XENDIT = "XENDIT"


class PaymentAttemptStatus(StrEnum):
    """Lifecycle status of an individual payment attempt."""

    PENDING = "PENDING"
    AUTHORIZED = "AUTHORIZED"
    PAID = "PAID"
    FAILED = "FAILED"
    EXPIRED = "EXPIRED"
    CANCELLED = "CANCELLED"
    REFUNDED = "REFUNDED"


class FeeType(StrEnum):
    """Fee calculation strategy (PERCENT uses integer basis points 0..10000)."""

    FLAT = "FLAT"
    PERCENT = "PERCENT"
    NONE = "NONE"


class RefundStatus(StrEnum):
    """Decision lifecycle of a refund request."""

    REQUESTED = "REQUESTED"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"


class RefundDestination(StrEnum):
    """Target destination where refunded funds are returned."""

    WALLET = "WALLET"
    ORIGINAL_METHOD = "ORIGINAL_METHOD"
