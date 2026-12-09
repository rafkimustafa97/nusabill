"""Pydantic v2 schemas and validators for product catalog endpoints."""

from datetime import datetime
from enum import StrEnum
import re
import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.enums import ProductCategory


SKU_PATTERN = re.compile(r"^[A-Z0-9_-]{2,64}$")


class ProductSort(StrEnum):
    """Supported deterministic sort modes for GET /products."""

    PRICE_ASC = "price_asc"
    PRICE_DESC = "price_desc"
    NAME = "name"


def normalize_and_validate_sku(raw_sku: str) -> str:
    """Trim, uppercase, and validate SKU format safe for URLs and data-testid."""
    cleaned = raw_sku.strip().upper()
    if not SKU_PATTERN.fullmatch(cleaned):
        raise ValueError(
            "SKU must be 2..64 characters using only uppercase letters, digits, hyphens, or underscores."
        )
    return cleaned


def clean_non_blank_name(raw_name: str) -> str:
    """Trim product name and reject blank strings."""
    cleaned = raw_name.strip()
    if not cleaned:
        raise ValueError("Product name cannot be blank.")
    return cleaned


class ProductCreateRequest(BaseModel):
    """Payload for POST /admin/products."""

    model_config = ConfigDict(extra="forbid")

    sku: str = Field(..., min_length=2, max_length=64)
    name: str = Field(..., min_length=1, max_length=150)
    description: str | None = Field(default=None, max_length=2000)
    category: ProductCategory
    price: int = Field(..., gt=0, description="Price in integer Rupiah (> 0)")
    validity_days: int = Field(..., gt=0, le=3650, description="Validity period in days (> 0)")
    active: bool = Field(default=True)

    @field_validator("sku")
    @classmethod
    def _validate_sku(cls, value: str) -> str:
        return normalize_and_validate_sku(value)

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        return clean_non_blank_name(value)


class ProductUpdateRequest(BaseModel):
    """Payload for PUT /admin/products/{id}."""

    model_config = ConfigDict(extra="forbid")

    sku: str = Field(..., min_length=2, max_length=64)
    name: str = Field(..., min_length=1, max_length=150)
    description: str | None = Field(default=None, max_length=2000)
    category: ProductCategory
    price: int = Field(..., gt=0, description="Price in integer Rupiah (> 0)")
    validity_days: int = Field(..., gt=0, le=3650, description="Validity period in days (> 0)")
    active: bool = Field(default=True)

    @field_validator("sku")
    @classmethod
    def _validate_sku(cls, value: str) -> str:
        return normalize_and_validate_sku(value)

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        return clean_non_blank_name(value)


class ProductResponse(BaseModel):
    """Product representation returned by public and admin catalog endpoints."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    sku: str
    name: str
    description: str | None
    category: ProductCategory
    price: int
    validity_days: int
    active: bool
    created_at: datetime
    updated_at: datetime


class ProductListResponse(BaseModel):
    """Paginated response envelope for GET /products."""

    items: list[ProductResponse]
    page: int
    page_size: int
    total: int
    total_pages: int
