"""Idempotent catalog & promo seed service reusable across CLI scripts and /test/reset."""

from datetime import timedelta
from typing import TypedDict
import uuid

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.clock import clock
from app.core.security import hash_password
from app.models.billing import AuditLog, Refund
from app.models.catalog import Product, Promo
from app.models.enums import (
    DiscountType,
    LedgerRefType,
    LedgerType,
    OrderStatus,
    PaymentAttemptStatus,
    PaymentMethodType,
    PaymentProvider,
    PaymentPurpose,
    ProductCategory,
    RefundDestination,
    RefundStatus,
    UserRole,
    UserStatus,
)
from app.models.order import Order, OrderItem
from app.models.payment import PaymentAttempt, PaymentEvent
from app.models.user import User
from app.models.wallet import Wallet

BASELINE_DEFAULT_PASSWORD = "Password123"
_CACHED_BASELINE_PASSWORD_HASH: str | None = None


def get_baseline_password_hash() -> str:
    """Compute Argon2id hash for baseline test users once per process for fast /test/reset."""
    global _CACHED_BASELINE_PASSWORD_HASH
    if _CACHED_BASELINE_PASSWORD_HASH is None:
        _CACHED_BASELINE_PASSWORD_HASH = hash_password(BASELINE_DEFAULT_PASSWORD)
    return _CACHED_BASELINE_PASSWORD_HASH


BASELINE_USERS: tuple[tuple[str, str, UserRole], ...] = (
    ("admin@nusabill.test", "Admin NusaBill", UserRole.ADMIN),
    ("cs@nusabill.test", "CS NusaBill", UserRole.CS),
    ("customer@nusabill.test", "Customer NusaBill", UserRole.CUSTOMER),
)


def seed_baseline_users(db: Session) -> dict[str, User]:
    """Idempotently upsert the 3 baseline test accounts (`admin`, `cs`, `customer`).

    `customer@nusabill.test` receives a clean zero-balance `Wallet` with zero ledger rows.
    """
    now = clock.now()
    pwd_hash = get_baseline_password_hash()
    emails = [item[0] for item in BASELINE_USERS]
    existing_by_email = {
        u.email.lower(): u
        for u in db.scalars(select(User).where(User.email.in_(emails))).all()
    }

    users_by_role: dict[str, User] = {}
    for email, full_name, role in BASELINE_USERS:
        user = existing_by_email.get(email)
        if user is None:
            user = User(
                email=email,
                password_hash=pwd_hash,
                full_name=full_name,
                role=role,
                status=UserStatus.ACTIVE,
                failed_login_count=0,
                locked_until=None,
                created_at=now,
                updated_at=now,
            )
            db.add(user)
            db.flush()
        else:
            user.password_hash = pwd_hash
            user.full_name = full_name
            user.role = role
            user.status = UserStatus.ACTIVE
            user.failed_login_count = 0
            user.locked_until = None
            user.updated_at = now
            db.flush()

        if role == UserRole.CUSTOMER:
            has_wallet = db.scalar(select(Wallet).where(Wallet.user_id == user.id))
            if has_wallet is None:
                db.add(
                    Wallet(
                        user_id=user.id,
                        balance=0,
                        created_at=now,
                        updated_at=now,
                    )
                )
                db.flush()

        users_by_role[role.value.lower()] = user

    db.commit()
    for user in users_by_role.values():
        db.refresh(user)
    return users_by_role


class SeedProductItem(TypedDict):
    """Static definition of a seeded digital catalog product."""

    sku: str
    name: str
    description: str
    category: ProductCategory
    price: int
    validity_days: int
    active: bool


SEED_PRODUCTS: list[SeedProductItem] = [
    # --- 10 DATA packages ---
    {
        "sku": "DATA-HARIAN-1GB",
        "name": "Paket Data Harian 1GB",
        "description": "Kuota internet 1GB berlaku 24 jam semua jaringan.",
        "category": ProductCategory.DATA,
        "price": 8_000,
        "validity_days": 1,
        "active": True,
    },
    {
        "sku": "DATA-HARIAN-3GB",
        "name": "Paket Data Harian 3GB",
        "description": "Kuota internet 3GB berlaku 3 hari semua jaringan.",
        "category": ProductCategory.DATA,
        "price": 15_000,
        "validity_days": 3,
        "active": True,
    },
    {
        "sku": "DATA-MINGGUAN-5GB",
        "name": "Paket Data Mingguan 5GB",
        "description": "Kuota utama 5GB aktif selama 7 hari.",
        "category": ProductCategory.DATA,
        "price": 25_000,
        "validity_days": 7,
        "active": True,
    },
    {
        "sku": "DATA-MINGGUAN-10GB",
        "name": "Paket Data Mingguan 10GB",
        "description": "Kuota utama 10GB + streaming malam 7 hari.",
        "category": ProductCategory.DATA,
        "price": 40_000,
        "validity_days": 7,
        "active": True,
    },
    {
        "sku": "DATA-BULANAN-10GB",
        "name": "Paket Data Bulanan 10GB",
        "description": "Kuota reguler 10GB aktif 30 hari.",
        "category": ProductCategory.DATA,
        "price": 50_000,
        "validity_days": 30,
        "active": True,
    },
    {
        "sku": "DATA-BULANAN-25GB",
        "name": "Paket Data Bulanan 25GB",
        "description": "Kuota reguler 25GB tanpa pembagian waktu 30 hari.",
        "category": ProductCategory.DATA,
        "price": 85_000,
        "validity_days": 30,
        "active": True,
    },
    {
        "sku": "DATA-BULANAN-50GB",
        "name": "Paket Data Bulanan 50GB",
        "description": "Kuota super 50GB untuk kerja remote dan streaming 30 hari.",
        "category": ProductCategory.DATA,
        "price": 135_000,
        "validity_days": 30,
        "active": True,
    },
    {
        "sku": "DATA-BULANAN-100GB",
        "name": "Paket Data Keluarga 100GB",
        "description": "Kuota besar 100GB bisa tethering 30 hari.",
        "category": ProductCategory.DATA,
        "price": 210_000,
        "validity_days": 30,
        "active": True,
    },
    {
        "sku": "DATA-MALAM-15GB",
        "name": "Paket Data Malam 15GB",
        "description": "Kuota malam pukul 00:00-06:00 aktif 30 hari.",
        "category": ProductCategory.DATA,
        "price": 22_000,
        "validity_days": 30,
        "active": True,
    },
    {
        "sku": "DATA-ROAMING-ASIA-5GB",
        "name": "Paket Roaming Asia Tenggara 5GB",
        "description": "Kuota roaming 5GB di 8 negara ASEAN selama 7 hari.",
        "category": ProductCategory.DATA,
        "price": 175_000,
        "validity_days": 7,
        "active": True,
    },
    # --- 10 PULSA denominations ---
    {
        "sku": "PULSA-REG-5K",
        "name": "Pulsa Reguler Rp5.000",
        "description": "Isi ulang pulsa reguler Rp5.000 menambah masa aktif 7 hari.",
        "category": ProductCategory.PULSA,
        "price": 6_500,
        "validity_days": 7,
        "active": True,
    },
    {
        "sku": "PULSA-REG-10K",
        "name": "Pulsa Reguler Rp10.000",
        "description": "Isi ulang pulsa reguler Rp10.000 menambah masa aktif 15 hari.",
        "category": ProductCategory.PULSA,
        "price": 11_500,
        "validity_days": 15,
        "active": True,
    },
    {
        "sku": "PULSA-REG-15K",
        "name": "Pulsa Reguler Rp15.000",
        "description": "Isi ulang pulsa reguler Rp15.000 menambah masa aktif 20 hari.",
        "category": ProductCategory.PULSA,
        "price": 16_500,
        "validity_days": 20,
        "active": True,
    },
    {
        "sku": "PULSA-REG-20K",
        "name": "Pulsa Reguler Rp20.000",
        "description": "Isi ulang pulsa reguler Rp20.000 menambah masa aktif 30 hari.",
        "category": ProductCategory.PULSA,
        "price": 21_500,
        "validity_days": 30,
        "active": True,
    },
    {
        "sku": "PULSA-REG-25K",
        "name": "Pulsa Reguler Rp25.000",
        "description": "Isi ulang pulsa reguler Rp25.000 menambah masa aktif 30 hari.",
        "category": ProductCategory.PULSA,
        "price": 25_000,
        "validity_days": 30,
        "active": True,
    },
    {
        "sku": "PULSA-REG-50K",
        "name": "Pulsa Reguler Rp50.000",
        "description": "Isi ulang pulsa reguler Rp50.000 menambah masa aktif 45 hari.",
        "category": ProductCategory.PULSA,
        "price": 50_000,
        "validity_days": 45,
        "active": True,
    },
    {
        "sku": "PULSA-REG-75K",
        "name": "Pulsa Reguler Rp75.000",
        "description": "Isi ulang pulsa reguler Rp75.000 menambah masa aktif 60 hari.",
        "category": ProductCategory.PULSA,
        "price": 75_000,
        "validity_days": 60,
        "active": True,
    },
    {
        "sku": "PULSA-REG-100K",
        "name": "Pulsa Reguler Rp100.000",
        "description": "Isi ulang pulsa reguler Rp100.000 menambah masa aktif 60 hari.",
        "category": ProductCategory.PULSA,
        "price": 100_000,
        "validity_days": 60,
        "active": True,
    },
    {
        "sku": "PULSA-REG-150K",
        "name": "Pulsa Reguler Rp150.000",
        "description": "Isi ulang pulsa reguler Rp150.000 menambah masa aktif 90 hari.",
        "category": ProductCategory.PULSA,
        "price": 150_000,
        "validity_days": 90,
        "active": True,
    },
    {
        "sku": "PULSA-REG-200K",
        "name": "Pulsa Reguler Rp200.000",
        "description": "Isi ulang pulsa reguler Rp200.000 menambah masa aktif 120 hari.",
        "category": ProductCategory.PULSA,
        "price": 200_000,
        "validity_days": 120,
        "active": True,
    },
    # --- 10 VOUCHER digital products ---
    {
        "sku": "VOUCHER-PLN-20K",
        "name": "Token Listrik PLN Rp20.000",
        "description": "Voucher token listrik prabayar PLN nominal Rp20.000.",
        "category": ProductCategory.VOUCHER,
        "price": 21_500,
        "validity_days": 365,
        "active": True,
    },
    {
        "sku": "VOUCHER-PLN-50K",
        "name": "Token Listrik PLN Rp50.000",
        "description": "Voucher token listrik prabayar PLN nominal Rp50.000.",
        "category": ProductCategory.VOUCHER,
        "price": 51_500,
        "validity_days": 365,
        "active": True,
    },
    {
        "sku": "VOUCHER-PLN-100K",
        "name": "Token Listrik PLN Rp100.000",
        "description": "Voucher token listrik prabayar PLN nominal Rp100.000.",
        "category": ProductCategory.VOUCHER,
        "price": 101_500,
        "validity_days": 365,
        "active": True,
    },
    {
        "sku": "VOUCHER-PLN-200K",
        "name": "Token Listrik PLN Rp200.000",
        "description": "Voucher token listrik prabayar PLN nominal Rp200.000.",
        "category": ProductCategory.VOUCHER,
        "price": 201_500,
        "validity_days": 365,
        "active": True,
    },
    {
        "sku": "VOUCHER-GAME-25K",
        "name": "Voucher Game Nusantara Rp25.000",
        "description": "Kode redeem saldo game online senilai Rp25.000.",
        "category": ProductCategory.VOUCHER,
        "price": 25_000,
        "validity_days": 180,
        "active": True,
    },
    {
        "sku": "VOUCHER-GAME-50K",
        "name": "Voucher Game Nusantara Rp50.000",
        "description": "Kode redeem saldo game online senilai Rp50.000.",
        "category": ProductCategory.VOUCHER,
        "price": 50_000,
        "validity_days": 180,
        "active": True,
    },
    {
        "sku": "VOUCHER-GAME-100K",
        "name": "Voucher Game Nusantara Rp100.000",
        "description": "Kode redeem saldo game online senilai Rp100.000.",
        "category": ProductCategory.VOUCHER,
        "price": 100_000,
        "validity_days": 180,
        "active": True,
    },
    {
        "sku": "VOUCHER-STREAM-30D",
        "name": "Voucher Streaming Film 30 Hari",
        "description": "Langganan streaming film HD selama 30 hari.",
        "category": ProductCategory.VOUCHER,
        "price": 59_000,
        "validity_days": 30,
        "active": True,
    },
    {
        "sku": "VOUCHER-MUSIK-30D",
        "name": "Voucher Musik Premium 30 Hari",
        "description": "Akses musik bebas iklan dan unduh offline 30 hari.",
        "category": ProductCategory.VOUCHER,
        "price": 49_000,
        "validity_days": 30,
        "active": True,
    },
    {
        "sku": "VOUCHER-BELANJA-500K",
        "name": "Voucher Belanja Digital Rp500.000",
        "description": "Gift card belanja marketplace digital senilai Rp500.000.",
        "category": ProductCategory.VOUCHER,
        "price": 500_000,
        "validity_days": 365,
        "active": True,
    },
]


def seed_catalog_products(db: Session) -> list[Product]:
    """Idempotently upsert all 30 realistic catalog products by SKU."""
    now = clock.now()
    existing_by_sku = {
        p.sku: p
        for p in db.scalars(
            select(Product).where(Product.sku.in_([item["sku"] for item in SEED_PRODUCTS]))
        ).all()
    }

    result: list[Product] = []
    for item in SEED_PRODUCTS:
        product = existing_by_sku.get(item["sku"])
        if product is None:
            product = Product(
                sku=item["sku"],
                name=item["name"],
                description=item["description"],
                category=item["category"],
                price=item["price"],
                validity_days=item["validity_days"],
                active=item["active"],
                created_at=now,
                updated_at=now,
            )
            db.add(product)
        else:
            product.name = item["name"]
            product.description = item["description"]
            product.category = item["category"]
            product.price = item["price"]
            product.validity_days = item["validity_days"]
            product.active = item["active"]
            product.updated_at = now
        result.append(product)

    db.commit()
    for product in result:
        db.refresh(product)
    return result


class SeedPromoItem(TypedDict):
    """Static definition of a seeded promotional code."""

    code: str
    discount_type: DiscountType
    value: int
    max_discount: int | None
    min_spend: int
    quota: int
    used: int
    start_offset_days: int
    end_offset_days: int
    active: bool


SEED_PROMOS: list[SeedPromoItem] = [
    {
        "code": "HEMAT10",
        "discount_type": DiscountType.PERCENT,
        "value": 1_000,  # 10.00% in bps
        "max_discount": 25_000,
        "min_spend": 20_000,
        "quota": 100,
        "used": 0,
        "start_offset_days": -7,
        "end_offset_days": 30,
        "active": True,
    },
    {
        "code": "POTONG15RB",
        "discount_type": DiscountType.FIXED,
        "value": 15_000,
        "max_discount": None,
        "min_spend": 50_000,
        "quota": 50,
        "used": 0,
        "start_offset_days": -7,
        "end_offset_days": 30,
        "active": True,
    },
    {
        "code": "EXPIRED20",
        "discount_type": DiscountType.PERCENT,
        "value": 2_000,  # 20.00% in bps (expired)
        "max_discount": 30_000,
        "min_spend": 10_000,
        "quota": 50,
        "used": 5,
        "start_offset_days": -30,
        "end_offset_days": -1,
        "active": True,
    },
    {
        "code": "HABIS50",
        "discount_type": DiscountType.PERCENT,
        "value": 5_000,  # 50.00% in bps (quota exhausted)
        "max_discount": 20_000,
        "min_spend": 10_000,
        "quota": 10,
        "used": 10,
        "start_offset_days": -7,
        "end_offset_days": 30,
        "active": True,
    },
    {
        "code": "SULTAN25",
        "discount_type": DiscountType.PERCENT,
        "value": 2_500,  # 25.00% in bps (high min_spend)
        "max_discount": 100_000,
        "min_spend": 300_000,
        "quota": 25,
        "used": 0,
        "start_offset_days": -7,
        "end_offset_days": 30,
        "active": True,
    },
]


def seed_promos(db: Session, *, preserve_consumed: bool = False) -> list[Promo]:
    """Idempotently upsert the 5 standard promos (active, fixed, expired, exhausted, high min_spend)."""
    now = clock.now()
    existing_by_code = {
        p.code: p
        for p in db.scalars(
            select(Promo).where(Promo.code.in_([item["code"] for item in SEED_PROMOS]))
        ).all()
    }

    result: list[Promo] = []
    for item in SEED_PROMOS:
        valid_from = now + timedelta(days=item["start_offset_days"])
        valid_to = now + timedelta(days=item["end_offset_days"])
        promo = existing_by_code.get(item["code"])
        if promo is None:
            promo = Promo(
                code=item["code"],
                discount_type=item["discount_type"],
                value=item["value"],
                max_discount=item["max_discount"],
                min_spend=item["min_spend"],
                quota=item["quota"],
                used=item["used"],
                valid_from=valid_from,
                valid_to=valid_to,
                active=item["active"],
                created_at=now,
                updated_at=now,
            )
            db.add(promo)
        else:
            promo.discount_type = item["discount_type"]
            promo.value = item["value"]
            promo.max_discount = item["max_discount"]
            promo.min_spend = item["min_spend"]
            promo.quota = item["quota"]
            if not preserve_consumed:
                promo.used = item["used"]
            promo.valid_from = valid_from
            promo.valid_to = valid_to
            promo.active = item["active"]
            promo.updated_at = now
        result.append(promo)

    db.commit()
    for promo in result:
        db.refresh(promo)
    return result


DEMO_STAFF_ACCOUNTS: tuple[tuple[str, str, UserRole], ...] = (
    ("admin@nusabill.test", "Admin NusaBill", UserRole.ADMIN),
    ("cs@nusabill.test", "CS NusaBill", UserRole.CS),
    ("cs2@nusabill.test", "Siti Rahma (CS)", UserRole.CS),
)

DEMO_CUSTOMER_ACCOUNTS: tuple[tuple[str, str, int], ...] = (
    ("customer@nusabill.test", "Customer NusaBill", 350_000),
    ("budi.santoso@nusabill.test", "Budi Santoso", 500_000),
    ("citra.lestari@nusabill.test", "Citra Lestari", 250_000),
    ("dimas.pratama@nusabill.test", "Dimas Pratama", 750_000),
    ("eka.putri@nusabill.test", "Eka Putri", 150_000),
    ("fajar.nugroho@nusabill.test", "Fajar Nugroho", 400_000),
    ("gita.permata@nusabill.test", "Gita Permata", 300_000),
    ("hendra.wijaya@nusabill.test", "Hendra Wijaya", 1_200_000),
    ("indah.kusuma@nusabill.test", "Indah Kusuma", 200_000),
    ("joko.susilo@nusabill.test", "Joko Susilo", 80_000),
)

DEMO_ORDER_STATUS_ROTATION: tuple[OrderStatus, ...] = (
    OrderStatus.DRAFT,
    OrderStatus.PENDING_PAYMENT,
    OrderStatus.PAID,
    OrderStatus.PROCESSING,
    OrderStatus.COMPLETED,
    OrderStatus.CANCELLED,
    OrderStatus.EXPIRED,
    OrderStatus.REFUND_REQUESTED,
    OrderStatus.REFUNDED,
    OrderStatus.REFUND_REJECTED,
)

DEMO_ORDER_SKUS: tuple[str, ...] = tuple(item["sku"] for item in SEED_PRODUCTS)

_PAID_OR_POST_PAID = frozenset(
    {
        OrderStatus.PAID,
        OrderStatus.PROCESSING,
        OrderStatus.COMPLETED,
        OrderStatus.REFUND_REQUESTED,
        OrderStatus.REFUNDED,
        OrderStatus.REFUND_REJECTED,
    }
)


class DemoSeedSummary(TypedDict):
    """Summary counts returned by `seed_demo_dataset`."""

    admins: int
    cs_users: int
    customers: int
    products: int
    promos: int
    orders_created: int
    orders_total: int


def _idempotent_demo_topup_in_tx(
    db: Session,
    *,
    user_id: uuid.UUID,
    amount: int,
    idem_key: str,
    description: str,
) -> None:
    """Credit positive `amount` once per `(user_id, idem_key)` keeping BR-09 ledger invariant intact."""
    from app.services.wallet_service import credit_wallet_in_tx

    existing = db.scalar(
        select(PaymentAttempt.id).where(
            PaymentAttempt.user_id == user_id,
            PaymentAttempt.idempotency_key == idem_key,
        )
    )
    if existing is not None or amount <= 0:
        return

    now = clock.now()
    attempt = PaymentAttempt(
        purpose=PaymentPurpose.TOPUP,
        order_id=None,
        user_id=user_id,
        method_type=PaymentMethodType.VA,
        channel="DEMO_SEED_TOPUP",
        provider=PaymentProvider.FAKE,
        provider_ref=f"DEMO-TOPUP-{idem_key.upper()}",
        amount=amount,
        fee=0,
        paid_amount=amount,
        status=PaymentAttemptStatus.PAID,
        expires_at=None,
        paid_at=now,
        idempotency_key=idem_key,
        request_payload={"amount": amount, "source": "demo_seed"},
        response_payload={"status": "PAID", "credited_amount": amount},
        created_at=now,
        updated_at=now,
    )
    db.add(attempt)
    db.flush()

    credit_wallet_in_tx(
        db,
        user_id=user_id,
        amount=amount,
        ledger_type=LedgerType.TOPUP,
        ref_type=LedgerRefType.PAYMENT_ATTEMPT,
        ref_id=attempt.id,
        description=description,
        now=now,
    )


def seed_demo_dataset(db: Session) -> DemoSeedSummary:
    """Idempotently seed 1 Admin, 2 CS, 10 Customers, 30 Products, 5 Promos, and 50 Orders."""
    from app.services.invoice_service import ensure_invoice_for_paid_order_in_tx
    from app.services.promo_service import calculate_promo_discount
    from app.services.wallet_service import (
        credit_wallet_in_tx,
        debit_wallet_in_tx,
        ensure_user_wallet,
    )

    products = seed_catalog_products(db)
    promos = seed_promos(db, preserve_consumed=True)
    products_by_sku = {p.sku: p for p in products}
    promos_by_code = {p.code: p for p in promos}

    now = clock.now()
    pwd_hash = get_baseline_password_hash()

    # 1. Upsert 1 Admin + 2 CS accounts
    staff_by_email: dict[str, User] = {}
    for email, full_name, role in DEMO_STAFF_ACCOUNTS:
        user = db.scalar(select(User).where(func.lower(User.email) == email.lower()))
        if user is None:
            user = User(
                email=email,
                password_hash=pwd_hash,
                full_name=full_name,
                role=role,
                status=UserStatus.ACTIVE,
                failed_login_count=0,
                locked_until=None,
                created_at=now,
                updated_at=now,
            )
            db.add(user)
            db.flush()
        else:
            user.full_name = full_name
            user.role = role
            user.status = UserStatus.ACTIVE
            user.updated_at = now
            db.flush()
        staff_by_email[email] = user

    # 2. Upsert 10 Customer accounts + wallets + initial spendable balances
    customers: list[User] = []
    for cust_idx, (email, full_name, init_balance) in enumerate(
        DEMO_CUSTOMER_ACCOUNTS,
        start=1,
    ):
        cust = db.scalar(select(User).where(func.lower(User.email) == email.lower()))
        if cust is None:
            cust = User(
                email=email,
                password_hash=pwd_hash,
                full_name=full_name,
                role=UserRole.CUSTOMER,
                status=UserStatus.ACTIVE,
                failed_login_count=0,
                locked_until=None,
                created_at=now,
                updated_at=now,
            )
            db.add(cust)
            db.flush()
        else:
            cust.full_name = full_name
            cust.role = UserRole.CUSTOMER
            cust.status = UserStatus.ACTIVE
            cust.updated_at = now
            db.flush()

        ensure_user_wallet(db, cust.id)
        _idempotent_demo_topup_in_tx(
            db,
            user_id=cust.id,
            amount=init_balance,
            idem_key=f"demo-wallet-init-{cust_idx:02d}",
            description=f"Initial demo wallet funding for {email}",
        )
        customers.append(cust)

    db.commit()

    admin_user = staff_by_email["admin@nusabill.test"]
    cs_reviewer = staff_by_email["cs2@nusabill.test"]
    hemat10 = promos_by_code["HEMAT10"]

    # 3. Idempotently seed 50 realistic orders across all 10 OrderStatus states (5 per status)
    orders_created = 0
    for idx in range(50):
        order_num = idx + 1
        idem_key = f"demo-seed-order-{order_num:02d}"
        customer = customers[idx % len(customers)]

        existing_order = db.scalar(
            select(Order.id).where(
                Order.user_id == customer.id,
                Order.idempotency_key == idem_key,
            )
        )
        if existing_order is not None:
            continue

        target_status = DEMO_ORDER_STATUS_ROTATION[idx % len(DEMO_ORDER_STATUS_ROTATION)]
        sku = DEMO_ORDER_SKUS[(idx * 3 + idx // 10) % len(DEMO_ORDER_SKUS)]
        product = products_by_sku[sku]
        qty = 2 if (idx % 4 == 1 and product.price <= 250_000) else 1
        subtotal = product.price * qty

        use_promo = (idx % 5 == 0) and subtotal >= hemat10.min_spend and hemat10.used < hemat10.quota
        discount = (
            calculate_promo_discount(
                subtotal=subtotal,
                discount_type=hemat10.discount_type,
                value=hemat10.value,
                max_discount=hemat10.max_discount,
            )
            if use_promo
            else 0
        )
        total = subtotal - discount

        created_ts = now - timedelta(hours=52 - order_num)
        expires_at = None
        paid_at = None

        if target_status == OrderStatus.PENDING_PAYMENT:
            created_ts = now - timedelta(minutes=3)
            expires_at = created_ts + timedelta(minutes=15)
        elif target_status == OrderStatus.EXPIRED:
            expires_at = created_ts + timedelta(minutes=15)
        elif target_status in _PAID_OR_POST_PAID:
            paid_at = created_ts + timedelta(minutes=2)

        order = Order(
            user_id=customer.id,
            created_by=customer.id,
            status=target_status,
            subtotal=subtotal,
            discount=discount,
            total=total,
            promo_id=hemat10.id if use_promo else None,
            expires_at=expires_at,
            paid_at=paid_at,
            idempotency_key=idem_key,
            created_at=created_ts,
            updated_at=paid_at or created_ts,
        )
        db.add(order)
        db.flush()

        db.add(
            OrderItem(
                order_id=order.id,
                product_id=product.id,
                qty=qty,
                unit_price=product.price,
                created_at=created_ts,
                updated_at=created_ts,
            )
        )
        db.flush()

        if target_status in _PAID_OR_POST_PAID:
            assert paid_at is not None
            if use_promo:
                hemat10.used += 1
                hemat10.updated_at = paid_at

            if total > 0:
                # Fund exact order total first so customer's spendable initial balance stays intact
                _idempotent_demo_topup_in_tx(
                    db,
                    user_id=customer.id,
                    amount=total,
                    idem_key=f"demo-order-fund-{order_num:02d}",
                    description=f"Historical demo funding for order {idem_key}",
                )
                debit_wallet_in_tx(
                    db,
                    user_id=customer.id,
                    amount=total,
                    ledger_type=LedgerType.PURCHASE,
                    ref_type=LedgerRefType.ORDER,
                    ref_id=order.id,
                    description=f"Demo wallet payment for order {order.id}",
                    now=paid_at,
                )
                pay_attempt = PaymentAttempt(
                    purpose=PaymentPurpose.ORDER,
                    order_id=order.id,
                    user_id=customer.id,
                    method_type=PaymentMethodType.WALLET,
                    channel="WALLET",
                    provider=PaymentProvider.FAKE,
                    provider_ref=f"DEMO-PAY-{order_num:04d}",
                    amount=total,
                    fee=0,
                    paid_amount=total,
                    status=PaymentAttemptStatus.PAID,
                    expires_at=None,
                    paid_at=paid_at,
                    idempotency_key=f"demo-pay-attempt-{order_num:02d}",
                    request_payload={"order_id": str(order.id), "method": "WALLET"},
                    response_payload={"gateway_mode": "success", "paid_amount": total},
                    created_at=paid_at,
                    updated_at=paid_at,
                )
                db.add(pay_attempt)
                db.flush()

                db.add(
                    PaymentEvent(
                        attempt_id=pay_attempt.id,
                        provider=PaymentProvider.FAKE,
                        provider_event_id=f"demo-evt-paid-{order_num:04d}",
                        event_type="payment.paid",
                        amount=total,
                        raw_payload={"attempt_id": str(pay_attempt.id), "status": "PAID"},
                        signature_valid=True,
                        received_at=paid_at,
                        processed_at=paid_at,
                        processing_result="PROCESSED_PAID",
                        created_at=paid_at,
                    )
                )

            ensure_invoice_for_paid_order_in_tx(db, order=order, issued_at=paid_at)

            if target_status in (
                OrderStatus.REFUND_REQUESTED,
                OrderStatus.REFUNDED,
                OrderStatus.REFUND_REJECTED,
            ):
                req_ts = paid_at + timedelta(minutes=10)
                decider = admin_user if total > 500_000 else cs_reviewer
                if target_status == OrderStatus.REFUND_REQUESTED:
                    rf_status = RefundStatus.REQUESTED
                    decided_by = None
                    decided_at = None
                    decision_reason = None
                elif target_status == OrderStatus.REFUNDED:
                    rf_status = RefundStatus.APPROVED
                    decided_by = decider.id
                    decided_at = req_ts + timedelta(minutes=5)
                    decision_reason = "Disetujui pada seed data demo."
                else:
                    rf_status = RefundStatus.REJECTED
                    decided_by = decider.id
                    decided_at = req_ts + timedelta(minutes=5)
                    decision_reason = "Voucher sudah ditukarkan pelanggan."

                refund = Refund(
                    order_id=order.id,
                    requested_by=customer.id,
                    amount=total,
                    reason=f"Pengajuan refund demo #{order_num:02d}",
                    decision_reason=decision_reason,
                    status=rf_status,
                    refund_destination=RefundDestination.WALLET,
                    decided_by=decided_by,
                    decided_at=decided_at,
                    created_at=req_ts,
                    updated_at=decided_at or req_ts,
                )
                db.add(refund)
                db.flush()

                if target_status == OrderStatus.REFUNDED:
                    assert decided_at is not None
                    if use_promo and hemat10.used > 0:
                        hemat10.used -= 1
                    credit_wallet_in_tx(
                        db,
                        user_id=customer.id,
                        amount=total,
                        ledger_type=LedgerType.REFUND,
                        ref_type=LedgerRefType.REFUND,
                        ref_id=refund.id,
                        description=f"Approved demo refund for order {order.id}",
                        now=decided_at,
                    )
                    db.add(
                        AuditLog(
                            actor_id=decider.id,
                            action="REFUND_APPROVE",
                            entity_type="REFUND",
                            entity_id=str(refund.id),
                            before_payload={"status": "REQUESTED", "amount": total},
                            after_payload={"status": "APPROVED", "amount": total},
                            created_at=decided_at,
                        )
                    )
                elif target_status == OrderStatus.REFUND_REJECTED:
                    assert decided_at is not None
                    db.add(
                        AuditLog(
                            actor_id=decider.id,
                            action="REFUND_REJECT",
                            entity_type="REFUND",
                            entity_id=str(refund.id),
                            before_payload={"status": "REQUESTED", "amount": total},
                            after_payload={
                                "status": "REJECTED",
                                "decision_reason": decision_reason,
                            },
                            created_at=decided_at,
                        )
                    )

        orders_created += 1

    db.commit()

    return {
        "admins": int(
            db.scalar(select(func.count(User.id)).where(User.role == UserRole.ADMIN)) or 0
        ),
        "cs_users": int(
            db.scalar(select(func.count(User.id)).where(User.role == UserRole.CS)) or 0
        ),
        "customers": int(
            db.scalar(select(func.count(User.id)).where(User.role == UserRole.CUSTOMER))
            or 0
        ),
        "products": len(products),
        "promos": len(promos),
        "orders_created": orders_created,
        "orders_total": int(db.scalar(select(func.count(Order.id))) or 0),
    }
