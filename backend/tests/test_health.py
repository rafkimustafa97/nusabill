"""Phase 0 tests for /health, /version, X-Request-Id, and uniform error format."""

import uuid

from fastapi.testclient import TestClient
import pytest


def test_health_returns_ok_and_request_id(client: TestClient) -> None:
    """GET /health returns 200 ok and generates a valid UUID X-Request-Id header."""
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert "X-Request-Id" in response.headers
    uuid.UUID(response.headers["X-Request-Id"])


def test_request_id_echoes_client_header(client: TestClient) -> None:
    """Middleware preserves incoming X-Request-Id for end-to-end trace correlation."""
    custom_id = "qa-trace-0001"
    response = client.get("/health", headers={"X-Request-Id": custom_id})

    assert response.status_code == 200
    assert response.headers["X-Request-Id"] == custom_id


def test_version_reads_git_sha_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """GET /version exposes commit SHA configured via GIT_SHA environment variable."""
    from app.core.config import get_settings
    from app.main import create_app

    monkeypatch.setenv("GIT_SHA", "abc1234def")
    get_settings.cache_clear()

    with TestClient(create_app()) as custom_client:
        response = custom_client.get("/version")

    assert response.status_code == 200
    body = response.json()
    assert body["git_sha"] == "abc1234def"
    get_settings.cache_clear()


def test_not_found_uses_uniform_error_format(client: TestClient) -> None:
    """Unknown routes return 404 with {code, message, details} and X-Request-Id."""
    response = client.get("/non-existent-endpoint")

    assert response.status_code == 404
    assert "X-Request-Id" in response.headers
    body = response.json()
    assert set(body.keys()) == {"code", "message", "details"}
    assert body["code"] == "NOT_FOUND"
    assert isinstance(body["message"], str)
    assert body["details"] == {}
