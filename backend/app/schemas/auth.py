"""Pydantic v2 request/response schemas and validators for authentication."""

from datetime import datetime
import re
import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.enums import UserRole, UserStatus


EMAIL_REGEX = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def validate_password_policy(value: str) -> str:
    """Enforce docs/SPEC.md section 1: >= 8 chars, must contain a letter and a digit."""
    if len(value) < 8:
        raise ValueError("Password must be at least 8 characters long.")
    if not any(ch.isalpha() for ch in value):
        raise ValueError("Password must contain at least one letter.")
    if not any(ch.isdigit() for ch in value):
        raise ValueError("Password must contain at least one digit.")
    return value


def normalize_email(value: str) -> str:
    """Trim and lowercase an email address and check basic syntactic validity."""
    cleaned = value.strip().lower()
    if not EMAIL_REGEX.fullmatch(cleaned):
        raise ValueError("Invalid email address format.")
    return cleaned


class RegisterRequest(BaseModel):
    """Payload for POST /auth/register (always creates CUSTOMER role)."""

    model_config = ConfigDict(extra="forbid")

    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., max_length=128)
    full_name: str = Field(..., min_length=1, max_length=150)

    @field_validator("email")
    @classmethod
    def _clean_email(cls, value: str) -> str:
        return normalize_email(value)

    @field_validator("password")
    @classmethod
    def _check_password(cls, value: str) -> str:
        return validate_password_policy(value)

    @field_validator("full_name")
    @classmethod
    def _clean_full_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Full name cannot be blank.")
        return cleaned


class LoginRequest(BaseModel):
    """Payload for POST /auth/login."""

    model_config = ConfigDict(extra="forbid")

    email: str = Field(..., min_length=1, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def _clean_login_email(cls, value: str) -> str:
        return value.strip().lower()


class RefreshRequest(BaseModel):
    """Payload for POST /auth/refresh."""

    model_config = ConfigDict(extra="forbid")

    refresh_token: str = Field(..., min_length=16, max_length=512)


class LogoutRequest(BaseModel):
    """Payload for POST /auth/logout."""

    model_config = ConfigDict(extra="forbid")

    refresh_token: str = Field(..., min_length=16, max_length=512)


class ChangePasswordRequest(BaseModel):
    """Payload for POST /auth/change-password."""

    model_config = ConfigDict(extra="forbid")

    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., max_length=128)

    @field_validator("new_password")
    @classmethod
    def _check_new_password(cls, value: str) -> str:
        return validate_password_policy(value)


class UserMeResponse(BaseModel):
    """Authenticated user profile returned by GET /me and POST /auth/register."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    full_name: str
    role: UserRole
    status: UserStatus
    created_at: datetime


class TokenPairResponse(BaseModel):
    """JWT access token and opaque refresh token returned on login and refresh."""

    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    expires_in: int = 900


class MessageResponse(BaseModel):
    """Simple confirmation envelope for logout and change-password."""

    message: str
