"""Phase 0 tests for /health (DB readiness), /version, ASGI X-Request-Id, config, and errors."""

from collections.abc import Generator
import uuid

from fastapi.testclient import TestClient
import pytest
from sqlalchemy.exc import OperationalError

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.main import create_app


def test_health_returns_ok_with_db_status_and_request_id(client: TestClient) -> None:
    """GET /health checks PostgreSQL connectivity and returns UUID X-Request-Id."""
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "database": "ok"}
    assert "X-Request-Id" in response.headers
    uuid.UUID(response.headers["X-Request-Id"])


def test_health_returns_503_when_db_unreachable() -> None:
    """GET /health returns 503 SERVICE_UNAVAILABLE envelope when DB query fails."""
    app = create_app()

    class BrokenSession:
        def execute(self, *_args: object, **_kwargs: object) -> None:
            raise OperationalError("SELECT 1", {}, Exception("connection refused"))

    def override_broken_db() -> Generator[BrokenSession, None, None]:
        yield BrokenSession()

    app.dependency_overrides[get_db] = override_broken_db

    with TestClient(app) as broken_client:
        response = broken_client.get("/health")

    assert response.status_code == 503
    assert "X-Request-Id" in response.headers
    body = response.json()
    assert body == {
        "code": "SERVICE_UNAVAILABLE",
        "message": "Database connectivity check failed.",
        "details": {"database": "unreachable"},
    }


def test_request_id_echoes_valid_and_rejects_malformed_header(client: TestClient) -> None:
    """Pure ASGI middleware preserves safe X-Request-Id and replaces unsafe/oversized values."""
    custom_id = "qa-trace_0001:step-A"
    ok_res = client.get("/health", headers={"X-Request-Id": custom_id})
    assert ok_res.status_code == 200
    assert ok_res.headers["X-Request-Id"] == custom_id

    bad_id = "invalid header with spaces and " + ("x" * 80)
    sanitized_res = client.get("/health", headers={"X-Request-Id": bad_id})
    assert sanitized_res.status_code == 200
    assert sanitized_res.headers["X-Request-Id"] != bad_id
    uuid.UUID(sanitized_res.headers["X-Request-Id"])


def test_version_reads_git_sha_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """GET /version exposes commit SHA configured via GIT_SHA environment variable."""
    monkeypatch.setenv("GIT_SHA", "abc1234def")
    get_settings.cache_clear()

    with TestClient(create_app()) as custom_client:
        response = custom_client.get("/version")

    assert response.status_code == 200
    assert response.json()["git_sha"] == "abc1234def"
    get_settings.cache_clear()


def test_not_found_and_method_not_allowed_use_uniform_error_format(client: TestClient) -> None:
    """Unknown routes (404) and disallowed methods (405) return {code, message, details}."""
    not_found = client.get("/non-existent-endpoint")
    assert not_found.status_code == 404
    assert "X-Request-Id" in not_found.headers
    assert not_found.json()["code"] == "NOT_FOUND"
    assert not_found.json()["details"] == {}

    wrong_method = client.delete("/health")
    assert wrong_method.status_code == 405
    assert "X-Request-Id" in wrong_method.headers
    assert wrong_method.json()["code"] == "METHOD_NOT_ALLOWED"


def test_settings_fail_fast_on_default_secrets_outside_dev() -> None:
    """Settings rejects placeholder secrets when APP_ENV is staging or production."""
    with pytest.raises(ValueError, match="JWT_SECRET"):
        Settings(APP_ENV="production")

    valid_prod = Settings(
        APP_ENV="production",
        JWT_SECRET="prod-strong-random-jwt-secret-key-2026-nusabill",
        WEBHOOK_SECRET="prod-strong-webhook-secret",
    )
    assert valid_prod.app_env == "production"
