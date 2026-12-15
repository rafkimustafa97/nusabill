"""Invoice HTML and refund lifecycle API endpoints (Phase 8)."""

import uuid

from fastapi import APIRouter, Body, Depends, Query, status
from fastapi.responses import HTMLResponse
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.deps import get_current_user, require_role
from app.models.enums import RefundStatus, UserRole
from app.models.user import User
from app.schemas.billing import (
    RefundApproveRequest,
    RefundCreateRequest,
    RefundListResponse,
    RefundRejectRequest,
    RefundResponse,
)
from app.services.invoice_service import render_order_invoice_html
from app.services.refund_service import (
    approve_refund,
    get_refund_detail,
    list_refunds,
    reject_refund,
    request_order_refund,
)

router = APIRouter(tags=["invoices & refunds"])


@router.get(
    "/orders/{order_id}/invoice",
    response_class=HTMLResponse,
)
def get_order_invoice(
    order_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> HTMLResponse:
    """Return printable HTML invoice for a paid order (404 if unpaid or owned by another customer)."""
    html_content = render_order_invoice_html(db, current_user, order_id)
    return HTMLResponse(
        content=html_content,
        status_code=status.HTTP_200_OK,
        headers={"X-Content-Type-Options": "nosniff"},
    )


@router.post(
    "/orders/{order_id}/refund",
    response_model=RefundResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_order_refund(
    order_id: uuid.UUID,
    payload: RefundCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RefundResponse:
    """Submit a refund request for a PAID or COMPLETED order within 7 days of payment."""
    return request_order_refund(db, current_user, order_id, payload)


@router.get(
    "/refunds",
    response_model=RefundListResponse,
)
def get_refunds_list(
    status_filter: RefundStatus | None = Query(default=None, alias="status"),
    order_id: uuid.UUID | None = Query(default=None),
    customer_id: uuid.UUID | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RefundListResponse:
    """List paginated refunds (CUSTOMER sees own order refunds; CS/ADMIN see all)."""
    return list_refunds(
        db,
        current_user,
        status=status_filter,
        order_id=order_id,
        customer_id=customer_id,
        page=page,
        page_size=page_size,
    )


@router.get(
    "/refunds/{refund_id}",
    response_model=RefundResponse,
)
def get_single_refund(
    refund_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RefundResponse:
    """Retrieve a single refund by UUID (404 for another customer's refund per BR-07)."""
    return get_refund_detail(db, current_user, refund_id)


@router.post(
    "/refunds/{refund_id}/approve",
    response_model=RefundResponse,
)
def approve_refund_request(
    refund_id: uuid.UUID,
    payload: RefundApproveRequest | None = Body(default=None),
    staff_user: User = Depends(require_role(UserRole.CS, UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> RefundResponse:
    """Approve a pending refund (CS up to Rp500,000; ADMIN unlimited; decider != requester)."""
    return approve_refund(db, staff_user, refund_id, payload)


@router.post(
    "/refunds/{refund_id}/reject",
    response_model=RefundResponse,
)
def reject_refund_request(
    refund_id: uuid.UUID,
    payload: RefundRejectRequest,
    staff_user: User = Depends(require_role(UserRole.CS, UserRole.ADMIN)),
    db: Session = Depends(get_db),
) -> RefundResponse:
    """Reject a pending refund with mandatory reason (CS or ADMIN; decider != requester)."""
    return reject_refund(db, staff_user, refund_id, payload)
