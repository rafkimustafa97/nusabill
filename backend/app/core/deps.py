"""FastAPI authentication and role-based access control (RBAC) dependencies."""

from collections.abc import Callable
import uuid

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import AppError
from app.core.security import decode_access_token
from app.models.enums import UserRole, UserStatus
from app.models.user import User


def _extract_bearer_token(request: Request) -> str:
    """Extract Bearer JWT from Authorization header or raise 401 UNAUTHORIZED."""
    auth_header = request.headers.get("Authorization", "").strip()
    if not auth_header:
        raise AppError(
            code="UNAUTHORIZED",
            message="Authentication token is required.",
            status_code=401,
        )

    parts = auth_header.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise AppError(
            code="UNAUTHORIZED",
            message="Authorization header must use Bearer token scheme.",
            status_code=401,
        )

    return parts[1].strip()


def get_current_user(
    request: Request,
    db: Session = Depends(get_db),
) -> User:
    """Resolve and validate the currently authenticated active user."""
    token = _extract_bearer_token(request)
    payload = decode_access_token(token)

    try:
        user_id = uuid.UUID(str(payload["sub"]))
    except (ValueError, KeyError) as exc:
        raise AppError(
            code="UNAUTHORIZED",
            message="Invalid subject claim in access token.",
            status_code=401,
        ) from exc

    user = db.get(User, user_id)
    if user is None:
        raise AppError(
            code="UNAUTHORIZED",
            message="Authenticated user no longer exists.",
            status_code=401,
        )

    if user.status != UserStatus.ACTIVE:
        raise AppError(
            code="FORBIDDEN",
            message="User account is suspended.",
            status_code=403,
        )

    return user


def require_role(*allowed_roles: UserRole) -> Callable[[User], User]:
    """Dependency factory restricting an endpoint to specific RBAC roles.

    - Missing/invalid token -> 401 UNAUTHORIZED
    - Authenticated but disallowed role (or suspended) -> 403 FORBIDDEN
    """
    allowed_set = set(allowed_roles)

    def role_checker(current_user: User = Depends(get_current_user)) -> User:
        if current_user.role not in allowed_set:
            raise AppError(
                code="FORBIDDEN",
                message="You do not have permission to perform this action.",
                status_code=403,
            )
        return current_user

    return role_checker
