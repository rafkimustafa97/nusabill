"""Phase 3 tests for product catalog browsing, filtering, sorting, Admin CRUD, audit logs, and seed."""

from collections.abc import Generator
from pathlib import Path
import uuid

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import delete, func, select

from app.core.database import SessionLocal, engine
from app.core.security import create_access_token, hash_password
from app.main import create_app
from app.models.billing import AuditLog
from app.models.catalog import Product
from app.models.enums import ProductCategory, UserRole, UserStatus
from app.models.order import OrderItem
from app.models.user import User
from app.services.seed_service import SEED_PRODUCTS, seed_catalog_products


@pytest.fixture(scope="module", autouse=True)
def ensure_migrated_schema() -> Generator[None, None, None]:
    """Ensure database schema is migrated to head before catalog tests."""
    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    engine.dispose()
    command.upgrade(cfg, "head")
    yield


@pytest.fixture
def clean_catalog() -> Generator[None, None, None]:
    """Isolate catalog products table per test (clearing referencing order_items first)."""
    with SessionLocal() as db:
        db.execute(delete(OrderItem))
        db.execute(delete(Product))
        db.commit()
    yield
    with SessionLocal() as db:
        db.execute(delete(OrderItem))
        db.execute(delete(Product))
        db.commit()


@pytest.fixture
def role_headers() -> dict[str, dict[str, str]]:
    """Create CUSTOMER, CS, and ADMIN users and return Bearer auth headers for each."""
    suffix = uuid.uuid4().hex[:8]
    with SessionLocal() as db:
        pw = hash_password("Password123")
        cust = User(
            email=f"cat.cust.{suffix}@nusabill.test",
            password_hash=pw,
            full_name="Catalog Customer",
            role=UserRole.CUSTOMER,
            status=UserStatus.ACTIVE,
        )
        cs = User(
            email=f"cat.cs.{suffix}@nusabill.test",
            password_hash=pw,
            full_name="Catalog CS",
            role=UserRole.CS,
            status=UserStatus.ACTIVE,
        )
        admin = User(
            email=f"cat.admin.{suffix}@nusabill.test",
            password_hash=pw,
            full_name="Catalog Admin",
            role=UserRole.ADMIN,
            status=UserStatus.ACTIVE,
        )
        db.add_all([cust, cs, admin])
        db.commit()

        cust_token, _ = create_access_token(cust.id, cust.role)
        cs_token, _ = create_access_token(cs.id, cs.role)
        admin_token, _ = create_access_token(admin.id, admin.role)

    return {
        "customer": {"Authorization": f"Bearer {cust_token}"},
        "cs": {"Authorization": f"Bearer {cs_token}"},
        "admin": {"Authorization": f"Bearer {admin_token}"},
    }


@pytest.fixture
def catalog_client() -> Generator[TestClient, None, None]:
    """Provide FastAPI TestClient for catalog tests."""
    with TestClient(create_app()) as test_client:
        yield test_client


def test_seed_catalog_products_is_idempotent_with_30_realistic_items(
    clean_catalog: None,
) -> None:
    """seed_catalog_products inserts 30 products (10 DATA, 10 PULSA, 10 VOUCHER) idempotently."""
    assert len(SEED_PRODUCTS) == 30

    with SessionLocal() as db:
        first_run = seed_catalog_products(db)
        assert len(first_run) == 30

        second_run = seed_catalog_products(db)
        assert len(second_run) == 30

        total_count = db.scalar(select(func.count(Product.id)))
        assert total_count == 30

        for cat in (ProductCategory.DATA, ProductCategory.PULSA, ProductCategory.VOUCHER):
            cat_count = db.scalar(
                select(func.count(Product.id)).where(Product.category == cat)
            )
            assert cat_count == 10


def test_catalog_requires_auth_and_enforces_admin_rbac(
    clean_catalog: None,
    catalog_client: TestClient,
    role_headers: dict[str, dict[str, str]],
) -> None:
    """Unauthenticated GET /products returns 401; CUSTOMER/CS on /admin/products returns 403."""
    unauth = catalog_client.get("/products")
    assert unauth.status_code == 401
    assert unauth.json()["code"] == "UNAUTHORIZED"

    sample_payload = {
        "sku": "DATA-RBAC-1",
        "name": "RBAC Test Data",
        "description": "Test",
        "category": "DATA",
        "price": 15_000,
        "validity_days": 7,
    }
    for non_admin in ("customer", "cs"):
        forbidden = catalog_client.post(
            "/admin/products",
            headers=role_headers[non_admin],
            json=sample_payload,
        )
        assert forbidden.status_code == 403
        assert forbidden.json()["code"] == "FORBIDDEN"


def test_admin_crud_soft_delete_visibility_and_audit_logs(
    clean_catalog: None,
    catalog_client: TestClient,
    role_headers: dict[str, dict[str, str]],
) -> None:
    """Admin CRUD normalizes SKU, hides soft-deleted items from CUSTOMER/CS, and writes audit logs."""
    # Create with lowercase SKU -> normalized to uppercase
    create_res = catalog_client.post(
        "/admin/products",
        headers=role_headers["admin"],
        json={
            "sku": "  voucher_promo-50  ",
            "name": "  Voucher Promo 50%  ",
            "description": "Diskon spesial 50% literal",
            "category": "VOUCHER",
            "price": 45_000,
            "validity_days": 30,
        },
    )
    assert create_res.status_code == 201
    created = create_res.json()
    product_id = created["id"]
    assert created["sku"] == "VOUCHER_PROMO-50"
    assert created["name"] == "Voucher Promo 50%"
    assert created["active"] is True

    # Duplicate SKU (case-insensitive via normalization) -> 409 CONFLICT
    dup_res = catalog_client.post(
        "/admin/products",
        headers=role_headers["admin"],
        json={
            "sku": "VOUCHER_PROMO-50",
            "name": "Duplicate SKU",
            "category": "VOUCHER",
            "price": 50_000,
            "validity_days": 30,
        },
    )
    assert dup_res.status_code == 409
    assert dup_res.json()["code"] == "CONFLICT"

    # Update price via PUT
    update_res = catalog_client.put(
        f"/admin/products/{product_id}",
        headers=role_headers["admin"],
        json={
            "sku": "VOUCHER_PROMO-50",
            "name": "Voucher Promo 50% Updated",
            "description": "Updated description",
            "category": "VOUCHER",
            "price": 42_000,
            "validity_days": 30,
            "active": True,
        },
    )
    assert update_res.status_code == 200
    assert update_res.json()["price"] == 42_000

    # Soft delete via DELETE -> active=false
    del_res = catalog_client.delete(
        f"/admin/products/{product_id}",
        headers=role_headers["admin"],
    )
    assert del_res.status_code == 200
    assert del_res.json()["active"] is False

    # CUSTOMER and CS do NOT see soft-deleted product in list OR detail (404 NOT_FOUND)
    for role in ("customer", "cs"):
        list_res = catalog_client.get("/products", headers=role_headers[role])
        assert list_res.status_code == 200
        assert list_res.json()["total"] == 0
        assert list_res.json()["total_pages"] == 0
        assert list_res.json()["items"] == []

        detail_res = catalog_client.get(
            f"/products/{product_id}",
            headers=role_headers[role],
        )
        assert detail_res.status_code == 404
        assert detail_res.json()["code"] == "NOT_FOUND"

    # ADMIN still sees soft-deleted product in list and detail
    admin_list = catalog_client.get("/products", headers=role_headers["admin"])
    assert admin_list.status_code == 200
    assert admin_list.json()["total"] == 1
    assert admin_list.json()["items"][0]["active"] is False

    admin_detail = catalog_client.get(
        f"/products/{product_id}",
        headers=role_headers["admin"],
    )
    assert admin_detail.status_code == 200
    assert admin_detail.json()["active"] is False

    # Verify BR-10 audit trail records PRODUCT_CREATE, PRODUCT_UPDATE, PRODUCT_DELETE
    with SessionLocal() as db:
        actions = list(
            db.scalars(
                select(AuditLog.action)
                .where(
                    AuditLog.entity_type == "PRODUCT",
                    AuditLog.entity_id == product_id,
                )
                .order_by(AuditLog.created_at.asc())
            ).all()
        )
        assert actions == ["PRODUCT_CREATE", "PRODUCT_UPDATE", "PRODUCT_DELETE"]


def test_filtering_sorting_tie_breaker_and_pagination_bounds(
    clean_catalog: None,
    catalog_client: TestClient,
    role_headers: dict[str, dict[str, str]],
) -> None:
    """Verify q (with SQL wildcard escaping), category, price range, sort tie-breaker, and pagination."""
    with SessionLocal() as db:
        seed_catalog_products(db)

    # Default pagination: page=1, page_size=20 -> 20 items, total=30, total_pages=2
    p1 = catalog_client.get("/products", headers=role_headers["customer"])
    assert p1.status_code == 200
    p1_body = p1.json()
    assert p1_body["page"] == 1
    assert p1_body["page_size"] == 20
    assert p1_body["total"] == 30
    assert p1_body["total_pages"] == 2
    assert len(p1_body["items"]) == 20

    p2 = catalog_client.get("/products?page=2&page_size=20", headers=role_headers["customer"])
    assert p2.status_code == 200
    assert len(p2.json()["items"]) == 10

    # Filter by category=PULSA and price range 20000..100000 sorted by price_asc
    filtered = catalog_client.get(
        "/products?category=PULSA&min_price=20000&max_price=100000&sort=price_asc",
        headers=role_headers["customer"],
    )
    assert filtered.status_code == 200
    f_items = filtered.json()["items"]
    assert all(item["category"] == "PULSA" for item in f_items)
    assert all(20_000 <= item["price"] <= 100_000 for item in f_items)
    prices = [item["price"] for item in f_items]
    assert prices == sorted(prices)

    # Deterministic tie-breaker on equal price Rp25.000 across categories: ordered by SKU ASC
    tie_res = catalog_client.get(
        "/products?min_price=25000&max_price=25000&sort=price_desc",
        headers=role_headers["customer"],
    )
    assert tie_res.status_code == 200
    tie_skus = [item["sku"] for item in tie_res.json()["items"]]
    assert tie_skus == ["DATA-MINGGUAN-5GB", "PULSA-REG-25K", "VOUCHER-GAME-25K"]

    # Query `q` searches SKU/name case-insensitively and escapes `%` literally
    q_res = catalog_client.get(
        "/products?q=roaming",
        headers=role_headers["customer"],
    )
    assert q_res.status_code == 200
    assert q_res.json()["total"] == 1
    assert q_res.json()["items"][0]["sku"] == "DATA-ROAMING-ASIA-5GB"

    wildcard_q = catalog_client.get(
        "/products?q=%25",  # literal '%' should NOT match all 30 products!
        headers=role_headers["customer"],
    )
    assert wildcard_q.status_code == 200
    assert wildcard_q.json()["total"] == 0

    # Out-of-bounds pagination & invalid price filter -> 422 VALIDATION_ERROR
    for bad_query in (
        "page=0",
        "page=-1",
        "page_size=0",
        "page_size=101",
        "min_price=-100",
        "max_price=-1",
        "min_price=50000&max_price=10000",
        "sort=invalid_sort",
        "category=UNKNOWN",
    ):
        bad_res = catalog_client.get(
            f"/products?{bad_query}",
            headers=role_headers["customer"],
        )
        assert bad_res.status_code == 422, f"Expected 422 for {bad_query}"
        assert bad_res.json()["code"] == "VALIDATION_ERROR"


@pytest.mark.parametrize(
    "invalid_payload",
    [
        {
            "sku": "BAD-PRICE-0",
            "name": "Zero Price",
            "category": "DATA",
            "price": 0,
            "validity_days": 7,
        },
        {
            "sku": "BAD-PRICE-NEG",
            "name": "Neg Price",
            "category": "DATA",
            "price": -5000,
            "validity_days": 7,
        },
        {
            "sku": "BAD SKU SPACES!",
            "name": "Invalid SKU Format",
            "category": "PULSA",
            "price": 10000,
            "validity_days": 7,
        },
        {
            "sku": "BAD-VALIDITY",
            "name": "Zero Validity",
            "category": "VOUCHER",
            "price": 10000,
            "validity_days": 0,
        },
    ],
)
def test_admin_create_product_rejects_invalid_constraints(
    clean_catalog: None,
    catalog_client: TestClient,
    role_headers: dict[str, dict[str, str]],
    invalid_payload: dict[str, object],
) -> None:
    """Admin product creation rejects non-positive prices, invalid SKUs, and zero validity."""
    res = catalog_client.post(
        "/admin/products",
        headers=role_headers["admin"],
        json=invalid_payload,
    )
    assert res.status_code == 422
    assert res.json()["code"] == "VALIDATION_ERROR"
