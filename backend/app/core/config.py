"""Application configuration loaded via environment variables."""

from functools import lru_cache

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


DEFAULT_JWT_SECRET = "change-me-local-jwt-secret-min-32-chars"
DEFAULT_TEST_SECRET = "change-me-local-test-secret"
DEFAULT_WEBHOOK_SECRET = "change-me-local-webhook-secret"
NON_TEST_HOOK_ENVS = frozenset({"production", "demo"})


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
    direct_database_url: str | None = Field(
        default=None,
        alias="DIRECT_DATABASE_URL",
    )
    db_disable_prepared_statements: bool = Field(
        default=False,
        alias="DB_DISABLE_PREPARED_STATEMENTS",
    )

    jwt_secret: str = Field(
        default=DEFAULT_JWT_SECRET,
        alias="JWT_SECRET",
    )
    test_secret: str = Field(
        default=DEFAULT_TEST_SECRET,
        alias="TEST_SECRET",
    )
    webhook_secret: str = Field(
        default=DEFAULT_WEBHOOK_SECRET,
        alias="WEBHOOK_SECRET",
    )
    cors_origins: str = Field(
        default="http://localhost:3000",
        alias="CORS_ORIGINS",
    )

    # Phase 11 core bug injection feature flags (all default OFF; forced OFF in production/demo)
    bug_double_charge: bool = Field(default=False, alias="BUG_DOUBLE_CHARGE")
    bug_negative_balance: bool = Field(default=False, alias="BUG_NEGATIVE_BALANCE")
    bug_promo_expired_ok: bool = Field(default=False, alias="BUG_PROMO_EXPIRED_OK")
    bug_idor_order: bool = Field(default=False, alias="BUG_IDOR_ORDER")
    bug_cs_refund_limit: bool = Field(default=False, alias="BUG_CS_REFUND_LIMIT")
    bug_wrong_rounding: bool = Field(default=False, alias="BUG_WRONG_ROUNDING")
    bug_slow_catalog: bool = Field(default=False, alias="BUG_SLOW_CATALOG")
    bug_state_skip: bool = Field(default=False, alias="BUG_STATE_SKIP")

    @property
    def cors_origin_list(self) -> list[str]:
        """Parse comma-separated CORS origins into a clean list."""
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def is_test_hooks_disabled_env(self) -> bool:
        """Return True when `/test/*` and `BUG_*` must be unconditionally disabled (`production`, `demo`)."""
        return self.app_env.strip().lower() in NON_TEST_HOOK_ENVS

    @property
    def migration_database_url(self) -> str:
        """Return session/direct DB URL (port 5432) for Alembic when set, else `database_url`."""
        direct = (self.direct_database_url or "").strip()
        return direct if direct else self.database_url

    @model_validator(mode="after")
    def validate_non_dev_secrets(self) -> "Settings":
        """Fail fast outside development/test if placeholder secrets or wildcard CORS are used."""
        env_lower = self.app_env.strip().lower()
        if env_lower not in {"development", "test"}:
            if self.jwt_secret == DEFAULT_JWT_SECRET or len(self.jwt_secret) < 32:
                raise ValueError(
                    "JWT_SECRET must be explicitly set to a strong >=32-char secret outside development/test."
                )
            if self.webhook_secret == DEFAULT_WEBHOOK_SECRET:
                raise ValueError(
                    "WEBHOOK_SECRET must be explicitly replaced outside development/test."
                )
            if not self.is_test_hooks_disabled_env and self.test_secret == DEFAULT_TEST_SECRET:
                raise ValueError(
                    "TEST_SECRET must be explicitly replaced in non-local environments (e.g. staging)."
                )
            if "*" in self.cors_origin_list or not self.cors_origin_list:
                raise ValueError(
                    "CORS_ORIGINS must specify explicit origin URLs (wildcard '*' is forbidden outside development/test)."
                )
        return self


@lru_cache
def get_settings() -> Settings:
    """Return cached settings instance."""
    return Settings()
