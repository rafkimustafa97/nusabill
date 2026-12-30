"""Pure ASGI HTTP middlewares for X-Request-Id tracing and NUL-byte input sanitization."""

import json
import re
from typing import Any
from urllib.parse import unquote_to_bytes
import uuid

from fastapi.responses import JSONResponse
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.errors import build_error_payload


REQUEST_ID_HEADER = "X-Request-Id"
SAFE_REQUEST_ID_PATTERN = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")


def resolve_request_id(raw_value: str | None) -> str:
    """Validate incoming X-Request-Id or fall back to a fresh UUID v4."""
    if raw_value is not None:
        candidate = raw_value.strip()
        if SAFE_REQUEST_ID_PATTERN.fullmatch(candidate):
            return candidate
    return str(uuid.uuid4())


def _contains_nul_char(value: Any) -> bool:
    """Recursively check decoded JSON structures for NUL (0x00) characters rejected by PostgreSQL TEXT/JSONB."""
    if isinstance(value, str):
        return "\x00" in value
    if isinstance(value, list):
        return any(_contains_nul_char(item) for item in value)
    if isinstance(value, dict):
        return any(
            _contains_nul_char(k) or _contains_nul_char(v) for k, v in value.items()
        )
    return False


class NulByteGuardMiddleware:
    """Reject NUL (0x00 / \\u0000) characters in URL, headers, or body with 422 VALIDATION_ERROR (LSN-010).

    PostgreSQL `TEXT`, `VARCHAR`, and `JSONB` types reject `0x00` bytes at the C driver level
    (`psycopg.DataError`). Rejecting them cleanly at the ASGI boundary prevents HTTP 500 crashes
    across all endpoints while preserving exact raw body bytes for downstream HMAC verification.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    @staticmethod
    async def _send_nul_validation_error(
        scope: Scope,
        receive: Receive,
        send: Send,
        location: str,
    ) -> None:
        response = JSONResponse(
            status_code=422,
            content=build_error_payload(
                code="VALIDATION_ERROR",
                message="Request input must not contain NUL (0x00) characters.",
                details={
                    "errors": [
                        {
                            "loc": [location],
                            "msg": "NUL (0x00) characters are not permitted.",
                            "type": "nul_byte_not_allowed",
                        }
                    ]
                },
            ),
        )
        await response(scope, receive, send)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        if "\x00" in scope.get("path", ""):
            await self._send_nul_validation_error(scope, receive, send, "path")
            return

        raw_qs: bytes = scope.get("query_string", b"")
        if b"\x00" in unquote_to_bytes(raw_qs):
            await self._send_nul_validation_error(scope, receive, send, "query")
            return

        for raw_name, raw_val in scope.get("headers", ()):
            if b"\x00" in raw_name or b"\x00" in raw_val:
                await self._send_nul_validation_error(scope, receive, send, "header")
                return

        chunks: list[bytes] = []
        more_body = True
        while more_body:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunks.append(message.get("body", b""))
            more_body = bool(message.get("more_body", False))

        body_bytes = b"".join(chunks)
        if body_bytes:
            if b"\x00" in body_bytes:
                await self._send_nul_validation_error(scope, receive, send, "body")
                return

            if b"\\u0000" in body_bytes.lower():
                try:
                    parsed_json = json.loads(body_bytes)
                except Exception:
                    parsed_json = None
                if parsed_json is not None and _contains_nul_char(parsed_json):
                    await self._send_nul_validation_error(scope, receive, send, "body")
                    return

        body_sent = False

        async def replay_receive() -> Message:
            nonlocal body_sent
            if not body_sent:
                body_sent = True
                return {
                    "type": "http.request",
                    "body": body_bytes,
                    "more_body": False,
                }
            return await receive()

        await self.app(scope, replay_receive, send)


class RequestIdMiddleware:
    """Pure ASGI middleware attaching a validated X-Request-Id to every HTTP response."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = Headers(scope=scope)
        request_id = resolve_request_id(headers.get(REQUEST_ID_HEADER))
        scope.setdefault("state", {})["request_id"] = request_id

        async def send_with_request_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                mutable_headers = MutableHeaders(scope=message)
                mutable_headers[REQUEST_ID_HEADER] = request_id
            await send(message)

        await self.app(scope, receive, send_with_request_id)
