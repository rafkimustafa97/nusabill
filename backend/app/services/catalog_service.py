"""Product catalog querying, pagination, and Admin CRUD business logic."""

import math
from typing import Any
import uuid

from sqlalchemy import String, case, func, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.bug_flags import BugFlag, is_bug_enabled
from app.core.clock import clock
from app.core.errors import AppError
from app.models.billing import AuditLog
from app.models.catalog import Product
from app.models.enums import ProductCategory, UserRole
from app.models.user import User
from app.schemas.catalog import (
    ProductCreateRequest,
    ProductListResponse,
    ProductResponse,
    ProductSort,
    ProductUpdateRequest,
)


def _escape_like(term: str) -> str:
    """Escape SQL LIKE/ILIKE metacharacters (`\\`, `%`, `_`) so input is literal."""
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _product_audit_snapshot(product: Product) -> dict[str, Any]:
    """Serialize mutable product fields for immutable audit_logs snapshots."""
    return {
        "sku": product.sku,
        "name": product.name,
        "description": product.description,
        "category": product.category.value,
        "price": product.price,
        "validity_days": product.validity_days,
        "active": product.active,
    }


def list_products(
    db: Session,
    current_user: User,
    *,
    q: str | None = None,
    category: ProductCategory | None = None,
    min_price: int | None = None,
    max_price: int | None = None,
    sort: ProductSort = ProductSort.NAME,
    page: int = 1,
    page_size: int = 20,
) -> ProductListResponse:
    """Return filtered, deterministically sorted, paginated catalog items."""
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
    if min_price is not None and min_price < 0:
        raise AppError(
            code="VALIDATION_ERROR",
            message="min_price cannot be negative.",
            status_code=422,
            details={"field": "min_price"},
        )
    if max_price is not None and max_price < 0:
        raise AppError(
            code="VALIDATION_ERROR",
            message="max_price cannot be negative.",
            status_code=422,
            details={"field": "max_price"},
        )
    if min_price is not None and max_price is not None and min_price > max_price:
        raise AppError(
            code="VALIDATION_ERROR",
            message="min_price cannot be greater than max_price.",
            status_code=422,
            details={"min_price": min_price, "max_price": max_price},
        )

    slow_catalog_bug = is_bug_enabled(BugFlag.BUG_SLOW_CATALOG)
    filters = []
    if current_user.role != UserRole.ADMIN:
        if slow_catalog_bug:
            # BUG_INJECTION: BUG_SLOW_CATALOG — non-sargable predicates defeat ix_products_category_active + N+1 loop
            filters.append((case((Product.active.is_(True), 1), else_=0) + 0) == 1)
        else:
            filters.append(Product.active.is_(True))

    if category is not None:
        if slow_catalog_bug:
            filters.append(
                func.concat(func.cast(Product.category, String), "") == category.value
            )
        else:
            filters.append(Product.category == category)

    if min_price is not None:
        filters.append(Product.price >= min_price)

    if max_price is not None:
        filters.append(Product.price <= max_price)

    if q is not None and q.strip():
        pattern = f"%{_escape_like(q.strip())}%"
        filters.append(
            or_(
                Product.name.ilike(pattern, escape="\\"),
                Product.sku.ilike(pattern, escape="\\"),
            )
        )

    count_stmt = select(func.count(Product.id)).where(*filters)
    total = int(db.scalar(count_stmt) or 0)
    total_pages = math.ceil(total / page_size) if total > 0 else 0

    if sort == ProductSort.PRICE_ASC:
        order_clauses = (Product.price.asc(), Product.sku.asc())
    elif sort == ProductSort.PRICE_DESC:
        order_clauses = (Product.price.desc(), Product.sku.asc())
    else:
        order_clauses = (func.lower(Product.name).asc(), Product.sku.asc())

    offset = (page - 1) * page_size
    items_stmt = (
        select(Product)
        .where(*filters)
        .order_by(*order_clauses)
        .offset(offset)
        .limit(page_size)
    )
    rows = list(db.scalars(items_stmt).all())

    if slow_catalog_bug:
        for row in rows:
            db.execute(
                text(
                    "SELECT COALESCE(SUM(oi.qty), 0), pg_sleep(0.012) "
                    "FROM order_items oi WHERE oi.product_id = :pid"
                ),
                {"pid": row.id},
            ).first()

    return ProductListResponse(
        items=[ProductResponse.model_validate(row) for row in rows],
        page=page,
        page_size=page_size,
        total=total,
        total_pages=total_pages,
    )


def get_product_by_id(
    db: Session,
    current_user: User,
    product_id: uuid.UUID,
) -> Product:
    """Fetch a single product, hiding inactive products from non-admin roles."""
    product = db.get(Product, product_id)
    if product is None:
        raise AppError(
            code="NOT_FOUND",
            message="Product not found.",
            status_code=404,
        )

    if not product.active and current_user.role != UserRole.ADMIN:
        raise AppError(
            code="NOT_FOUND",
            message="Product not found.",
            status_code=404,
        )

    return product


def create_product(
    db: Session,
    admin_user: User,
    payload: ProductCreateRequest,
) -> Product:
    """Create a new product and record PRODUCT_CREATE in audit_logs (BR-10)."""
    existing = db.scalar(select(Product.id).where(Product.sku == payload.sku))
    if existing is not None:
        raise AppError(
            code="CONFLICT",
            message="Product SKU already exists.",
            status_code=409,
            details={"sku": payload.sku},
        )

    now = clock.now()
    product = Product(
        sku=payload.sku,
        name=payload.name,
        description=payload.description,
        category=payload.category,
        price=payload.price,
        validity_days=payload.validity_days,
        active=payload.active,
        created_at=now,
        updated_at=now,
    )
    db.add(product)

    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise AppError(
            code="CONFLICT",
            message="Product SKU already exists.",
            status_code=409,
            details={"sku": payload.sku},
        ) from exc

    db.add(
        AuditLog(
            actor_id=admin_user.id,
            action="PRODUCT_CREATE",
            entity_type="PRODUCT",
            entity_id=str(product.id),
            before_payload=None,
            after_payload=_product_audit_snapshot(product),
            created_at=now,
        )
    )
    db.commit()
    db.refresh(product)
    return product


def update_product(
    db: Session,
    admin_user: User,
    product_id: uuid.UUID,
    payload: ProductUpdateRequest,
) -> Product:
    """Update an existing product and record PRODUCT_UPDATE in audit_logs (BR-10)."""
    product = db.get(Product, product_id)
    if product is None:
        raise AppError(
            code="NOT_FOUND",
            message="Product not found.",
            status_code=404,
        )

    if payload.sku != product.sku:
        conflict = db.scalar(
            select(Product.id).where(
                Product.sku == payload.sku,
                Product.id != product.id,
            )
        )
        if conflict is not None:
            raise AppError(
                code="CONFLICT",
                message="Product SKU already exists.",
                status_code=409,
                details={"sku": payload.sku},
            )

    before_snapshot = _product_audit_snapshot(product)
    now = clock.now()

    product.sku = payload.sku
    product.name = payload.name
    product.description = payload.description
    product.category = payload.category
    product.price = payload.price
    product.validity_days = payload.validity_days
    product.active = payload.active
    product.updated_at = now

    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise AppError(
            code="CONFLICT",
            message="Product SKU already exists.",
            status_code=409,
            details={"sku": payload.sku},
        ) from exc

    db.add(
        AuditLog(
            actor_id=admin_user.id,
            action="PRODUCT_UPDATE",
            entity_type="PRODUCT",
            entity_id=str(product.id),
            before_payload=before_snapshot,
            after_payload=_product_audit_snapshot(product),
            created_at=now,
        )
    )
    db.commit()
    db.refresh(product)
    return product


def soft_delete_product(
    db: Session,
    admin_user: User,
    product_id: uuid.UUID,
) -> Product:
    """Soft-delete a product (`active = False`) and record PRODUCT_DELETE in audit_logs."""
    product = db.get(Product, product_id)
    if product is None:
        raise AppError(
            code="NOT_FOUND",
            message="Product not found.",
            status_code=404,
        )

    before_snapshot = _product_audit_snapshot(product)
    now = clock.now()
    product.active = False
    product.updated_at = now

    db.add(
        AuditLog(
            actor_id=admin_user.id,
            action="PRODUCT_DELETE",
            entity_type="PRODUCT",
            entity_id=str(product.id),
            before_payload=before_snapshot,
            after_payload=_product_audit_snapshot(product),
            created_at=now,
        )
    )
    db.commit()
    db.refresh(product)
    return product
