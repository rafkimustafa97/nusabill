"""Admin promo CRUD API endpoints (`/admin/promos`)."""

import uuid

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.deps import require_role
from app.models.catalog import Promo
from app.models.enums import UserRole
from app.models.user import User
from app.schemas.promo import (
    PromoCreateRequest,
    PromoListResponse,
    PromoResponse,
    PromoUpdateRequest,
)
from app.services.promo_service import (
    create_promo,
    get_admin_promo_by_id,
    list_admin_promos,
    soft_delete_promo,
    update_promo,
)

router = APIRouter(tags=["promos"])


@router.get("/admin/promos", response_model=PromoListResponse)
def admin_list_promos(
    q: str | None = Query(default=None, max_length=64),
    active: bool | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    _admin_user: User = Depends(require_role(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> PromoListResponse:
    """List all promotional codes with pagination and optional filters (ADMIN only)."""
    return list_admin_promos(
        db,
        q=q,
        active=active,
        page=page,
        page_size=page_size,
    )


@router.get("/admin/promos/{promo_id}", response_model=PromoResponse)
def admin_get_promo(
    promo_id: uuid.UUID,
    _admin_user: User = Depends(require_role(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Promo:
    """Retrieve single promo details by UUID (ADMIN only)."""
    return get_admin_promo_by_id(db, promo_id)


@router.post(
    "/admin/promos",
    response_model=PromoResponse,
    status_code=status.HTTP_201_CREATED,
)
def admin_create_promo(
    payload: PromoCreateRequest,
    admin_user: User = Depends(require_role(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Promo:
    """Create a new promotional code and write PROMO_CREATE audit log (ADMIN only)."""
    return create_promo(db, admin_user, payload)


@router.put("/admin/promos/{promo_id}", response_model=PromoResponse)
def admin_update_promo(
    promo_id: uuid.UUID,
    payload: PromoUpdateRequest,
    admin_user: User = Depends(require_role(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Promo:
    """Update an existing promo and write PROMO_UPDATE audit log (ADMIN only)."""
    return update_promo(db, admin_user, promo_id, payload)


@router.delete("/admin/promos/{promo_id}", response_model=PromoResponse)
def admin_delete_promo(
    promo_id: uuid.UUID,
    admin_user: User = Depends(require_role(UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> Promo:
    """Soft-delete a promo by setting active=false and write PROMO_DELETE audit log."""
    return soft_delete_promo(db, admin_user, promo_id)
