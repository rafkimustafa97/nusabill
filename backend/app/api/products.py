"""Authenticated catalog browsing and Admin product CRUD API endpoints."""

import uuid

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.deps import get_current_user, require_role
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
from app.services.catalog_service import (
    create_product,
    get_product_by_id,
    list_products,
    soft_delete_product,
    update_product,
)

router = APIRouter(tags=["products"])


@router.get("/products", response_model=ProductListResponse)
def get_products(
    q: str | None = Query(default=None, max_length=150),
    category: ProductCategory | None = Query(default=None),
    min_price: int | None = Query(default=None),
    max_price: int | None = Query(default=None),
    sort: ProductSort = Query(default=ProductSort.NAME),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ProductListResponse:
    """List products (active-only for CUSTOMER/CS, all products for ADMIN)."""
    return list_products(
        db,
        current_user,
        q=q,
        category=category,
        min_price=min_price,
        max_price=max_price,
        sort=sort,
        page=page,
        page_size=page_size,
    )


@router.get("/products/{product_id}", response_model=ProductResponse)
def get_product_detail(
    product_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Product:
    """Retrieve single product details by UUID."""
    return get_product_by_id(db, current_user, product_id)


@router.post(
    "/admin/products",
    response_model=ProductResponse,
    status_code=status.HTTP_201_CREATED,
)
def admin_create_product(
    payload: ProductCreateRequest,
    admin_user: User = Depends(require_role(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Product:
    """Create a new catalog product (ADMIN only)."""
    return create_product(db, admin_user, payload)


@router.put("/admin/products/{product_id}", response_model=ProductResponse)
def admin_update_product(
    product_id: uuid.UUID,
    payload: ProductUpdateRequest,
    admin_user: User = Depends(require_role(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Product:
    """Update an existing catalog product (ADMIN only)."""
    return update_product(db, admin_user, product_id, payload)


@router.delete("/admin/products/{product_id}", response_model=ProductResponse)
def admin_delete_product(
    product_id: uuid.UUID,
    admin_user: User = Depends(require_role(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Product:
    """Soft-delete a catalog product by setting active=false (ADMIN only)."""
    return soft_delete_product(db, admin_user, product_id)
