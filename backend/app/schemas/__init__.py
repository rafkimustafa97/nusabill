"""Pydantic v2 schemas package."""

from typing import Any

from pydantic import BaseModel, Field


class ErrorResponse(BaseModel):
    """Standard error envelope defined in docs/SPEC.md."""

    code: str
    message: str
    details: dict[str, Any] = Field(default_factory=dict)


class HealthResponse(BaseModel):
    """Response model for GET /health."""

    status: str


class VersionResponse(BaseModel):
    """Response model for GET /version."""

    git_sha: str
    environment: str
