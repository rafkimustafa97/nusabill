"""System endpoints for liveness/DB readiness check and build version inspection."""

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.core.errors import AppError
from app.schemas import HealthResponse, VersionResponse

router = APIRouter(tags=["system"])


@router.get("/health", response_model=HealthResponse)
def get_health(db: Session = Depends(get_db)) -> HealthResponse:
    """Verify application liveness and PostgreSQL database connectivity (SELECT 1)."""
    try:
        db.execute(text("SELECT 1"))
    except SQLAlchemyError as exc:
        raise AppError(
            code="SERVICE_UNAVAILABLE",
            message="Database connectivity check failed.",
            status_code=503,
            details={"database": "unreachable"},
        ) from exc

    return HealthResponse(status="ok", database="ok")


@router.get("/version", response_model=VersionResponse)
def get_version() -> VersionResponse:
    """Return current build commit SHA from GIT_SHA environment variable."""
    settings = get_settings()
    return VersionResponse(
        git_sha=settings.git_sha,
        environment=settings.app_env,
    )
