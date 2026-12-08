"""Application configuration loaded via environment variables."""

from functools import lru_cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed application settings backed by environment variables."""

    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    app_name: str = Field(default="NusaBill", alias="APP_NAME")
    app_env: str = Field(default="development", alias="APP_ENV")
    git_sha: str = Field(default="dev", alias="GIT_SHA")

    database_url: str = Field(
        default="postgresql+psycopg://nusabill:nusabill_dev_password@localhost:5432/nusabill",
        alias="DATABASE_URL",
    )

    jwt_secret: str = Field(
        default="change-me-local-jwt-secret-min-32-chars",
        alias="JWT_SECRET",
    )
    test_secret: str = Field(
        default="change-me-local-test-secret",
        alias="TEST_SECRET",
    )
    webhook_secret: str = Field(
        default="change-me-local-webhook-secret",
        alias="WEBHOOK_SECRET",
    )
    cors_origins: str = Field(
        default="http://localhost:3000",
        alias="CORS_ORIGINS",
    )

    @property
    def cors_origin_list(self) -> list[str]:
        """Parse comma-separated CORS origins into a clean list."""
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    """Return cached settings instance."""
    return Settings()
