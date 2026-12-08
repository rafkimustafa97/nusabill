"""HTTP middleware for request tracing and correlation via X-Request-Id."""

import uuid

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response

from app.core.errors import build_error_payload
from fastapi.responses import JSONResponse


REQUEST_ID_HEADER = "X-Request-Id"


class RequestIdMiddleware(BaseHTTPMiddleware):
    """Attach a deterministic or generated UUID X-Request-Id to every response."""

    async def dispatch(
        self,
        request: Request,
        call_next: RequestResponseEndpoint,
    ) -> Response:
        incoming_id = request.headers.get(REQUEST_ID_HEADER, "").strip()
        request_id = incoming_id if incoming_id else str(uuid.uuid4())
        request.state.request_id = request_id

        try:
            response = await call_next(request)
        except Exception:
            response = JSONResponse(
                status_code=500,
                content=build_error_payload(
                    code="INTERNAL_ERROR",
                    message="An unexpected internal error occurred.",
                    details={},
                ),
            )

        response.headers[REQUEST_ID_HEADER] = request_id
        return response
