"""Payment gateway callback/webhook API endpoints."""

import json

from fastapi import APIRouter, Depends, Header, Request
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import AppError, sanitize_validation_errors
from app.schemas.payment import PaymentCallbackRequest, PaymentCallbackResponse
from app.services.payment_service import (
    process_fake_gateway_callback,
    verify_webhook_signature,
)

router = APIRouter(tags=["payments"])


@router.post("/payments/callback", response_model=PaymentCallbackResponse)
async def handle_payment_callback(
    request: Request,
    x_webhook_signature: str | None = Header(default=None, alias="X-Webhook-Signature"),
    db: Session = Depends(get_db),
) -> PaymentCallbackResponse:
    """Receive and verify HMAC-signed fake gateway callbacks idempotently."""
    raw_body = await request.body()

    try:
        parsed_json = json.loads(raw_body.decode("utf-8")) if raw_body else {}
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        if not verify_webhook_signature(raw_body, x_webhook_signature):
            raise AppError(
                code="WEBHOOK_SIGNATURE_INVALID",
                message="Webhook HMAC signature verification failed.",
                status_code=401,
            ) from exc
        raise AppError(
            code="VALIDATION_ERROR",
            message="Invalid JSON body in payment callback.",
            status_code=422,
        ) from exc

    try:
        callback_payload = PaymentCallbackRequest.model_validate(parsed_json)
    except ValidationError as exc:
        if not verify_webhook_signature(raw_body, x_webhook_signature):
            raise AppError(
                code="WEBHOOK_SIGNATURE_INVALID",
                message="Webhook HMAC signature verification failed.",
                status_code=401,
            ) from exc
        raise AppError(
            code="VALIDATION_ERROR",
            message="Payment callback payload validation failed.",
            status_code=422,
            details={"errors": sanitize_validation_errors(exc.errors())},
        ) from exc

    return process_fake_gateway_callback(
        db,
        raw_body=raw_body,
        signature_header=x_webhook_signature,
        payload=callback_payload,
    )
