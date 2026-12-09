"""Authentication and current-user API endpoints."""

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.deps import get_current_user
from app.models.user import User
from app.schemas.auth import (
    ChangePasswordRequest,
    LoginRequest,
    LogoutRequest,
    MessageResponse,
    RefreshRequest,
    RegisterRequest,
    TokenPairResponse,
    UserMeResponse,
)
from app.services.auth_service import (
    authenticate_user,
    change_user_password,
    register_customer,
    revoke_refresh_token,
    rotate_refresh_token,
)

router = APIRouter(tags=["auth"])


@router.post(
    "/auth/register",
    response_model=UserMeResponse,
    status_code=status.HTTP_201_CREATED,
)
def register(
    payload: RegisterRequest,
    db: Session = Depends(get_db),
) -> User:
    """Register a new CUSTOMER account and initialize its wallet."""
    return register_customer(db, payload)


@router.post("/auth/login", response_model=TokenPairResponse)
def login(
    payload: LoginRequest,
    db: Session = Depends(get_db),
) -> TokenPairResponse:
    """Authenticate user credentials and issue JWT access + refresh token pair."""
    return authenticate_user(db, payload)


@router.post("/auth/refresh", response_model=TokenPairResponse)
def refresh(
    payload: RefreshRequest,
    db: Session = Depends(get_db),
) -> TokenPairResponse:
    """Rotate a valid refresh token and issue a fresh token pair."""
    return rotate_refresh_token(db, payload.refresh_token)


@router.post("/auth/logout", response_model=MessageResponse)
def logout(
    payload: LogoutRequest,
    db: Session = Depends(get_db),
) -> MessageResponse:
    """Revoke a refresh token session."""
    revoke_refresh_token(db, payload.refresh_token)
    return MessageResponse(message="Logged out successfully.")


@router.post("/auth/change-password", response_model=MessageResponse)
def change_password(
    payload: ChangePasswordRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> MessageResponse:
    """Update password for the authenticated user and revoke existing refresh sessions."""
    change_user_password(db, current_user, payload)
    return MessageResponse(message="Password updated successfully.")


@router.get("/me", response_model=UserMeResponse)
def get_me(current_user: User = Depends(get_current_user)) -> User:
    """Return profile of the currently authenticated user."""
    return current_user
