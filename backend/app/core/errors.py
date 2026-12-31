"""Uniform error handling enforcing docs/SPEC.md format: {code, message, details}."""

from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException


HTTP_STATUS_TO_CODE: dict[int, str] = {
    401: "UNAUTHORIZED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    405: "METHOD_NOT_ALLOWED",
    409: "CONFLICT",
    422: "VALIDATION_ERROR",
    423: "AUTH_LOCKED",
    503: "SERVICE_UNAVAILABLE",
}


class AppError(Exception):
    """Domain/business exception mapped directly to the SPEC error contract."""

    def __init__(
        self,
        code: str,
        message: str,
        status_code: int = 400,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details: dict[str, Any] = details or {}


def build_error_payload(
    code: str,
    message: str,
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Construct the canonical error body required by docs/SPEC.md."""
    return {
        "code": code,
        "message": message,
        "details": details if details is not None else {},
    }


def sanitize_validation_errors(raw_errors: Any) -> list[dict[str, Any]]:
    """Strip non-JSON-serializable Pydantic v2 `ctx.error` objects from ValidationError entries."""
    sanitized: list[dict[str, Any]] = []
    for err in raw_errors:
        sanitized.append(
            {
                "loc": list(err.get("loc", ())),
                "msg": str(err.get("msg", "")),
                "type": str(err.get("type", "")),
            }
        )
    return sanitized


def _attach_request_id(request: Request, response: JSONResponse) -> JSONResponse:
    """Guarantee X-Request-Id header is present even on unhandled exception responses."""
    request_id = getattr(request.state, "request_id", None)
    if request_id and "X-Request-Id" not in response.headers:
        response.headers["X-Request-Id"] = request_id
    return response


def register_exception_handlers(app: FastAPI) -> None:
    """Register global exception handlers so every error matches {code, message, details}."""

    @app.exception_handler(AppError)
    async def handle_app_error(request: Request, exc: AppError) -> JSONResponse:
        response = JSONResponse(
            status_code=exc.status_code,
            content=build_error_payload(exc.code, exc.message, exc.details),
        )
        return _attach_request_id(request, response)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        request: Request,
        exc: RequestValidationError,
    ) -> JSONResponse:
        response = JSONResponse(
            status_code=422,
            content=build_error_payload(
                code="VALIDATION_ERROR",
                message="Request validation failed.",
                details={"errors": sanitize_validation_errors(exc.errors())},
            ),
        )
        return _attach_request_id(request, response)

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(
        request: Request,
        exc: StarletteHTTPException,
    ) -> JSONResponse:
        if isinstance(exc.detail, dict) and "code" in exc.detail and "message" in exc.detail:
            payload = build_error_payload(
                code=str(exc.detail["code"]),
                message=str(exc.detail["message"]),
                details=dict(exc.detail.get("details") or {}),
            )
        else:
            code = HTTP_STATUS_TO_CODE.get(exc.status_code, f"HTTP_{exc.status_code}")
            message = str(exc.detail) if exc.detail else "HTTP error."
            payload = build_error_payload(code=code, message=message, details={})

        response = JSONResponse(
            status_code=exc.status_code,
            content=payload,
            headers=exc.headers,
        )
        return _attach_request_id(request, response)

    @app.exception_handler(Exception)
    async def handle_unexpected_exception(request: Request, exc: Exception) -> JSONResponse:
        response = JSONResponse(
            status_code=500,
            content=build_error_payload(
                code="INTERNAL_ERROR",
                message="An unexpected internal error occurred.",
                details={},
            ),
        )
        return _attach_request_id(request, response)
