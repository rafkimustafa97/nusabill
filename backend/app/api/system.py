"""System endpoints for liveness check and build version inspection."""

from fastapi import APIRouter

from app.core.config import get_settings
from app.schemas import HealthResponse, VersionResponse

router = APIRouter(tags=["system"])


@router.get("/health", response_model=HealthResponse)
def get_health() -> HealthResponse:
    """Return service liveness status."""
    return HealthResponse(status="ok")


@router.get("/version", response_model=VersionResponse)
def get_version() -> VersionResponse:
    """Return current build commit SHA from GIT_SHA environment variable."""
    settings = get_settings()
    return VersionResponse(
        git_sha=settings.git_sha,
        environment=settings.app_env,
    )
