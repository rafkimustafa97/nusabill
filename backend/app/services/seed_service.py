"""Idempotent catalog seed service reusable across CLI scripts and /test/reset."""

from typing import TypedDict

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.clock import clock
from app.models.catalog import Product
from app.models.enums import ProductCategory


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
