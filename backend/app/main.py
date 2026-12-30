"""FastAPI application entry point for NusaBill."""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.admin import router as admin_router
from app.api.auth import router as auth_router
from app.api.orders import router as orders_router
from app.api.payments import router as payments_router
from app.api.products import router as products_router
from app.api.promos import router as promos_router
from app.api.refunds import router as refunds_router
from app.api.system import router as system_router
from app.api.test_hooks import router as test_hooks_router
from app.api.wallet import router as wallet_router
from app.core.config import get_settings
from app.core.errors import register_exception_handlers
from app.core.middleware import NulByteGuardMiddleware, RequestIdMiddleware


ALLOWED_CORS_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
ALLOWED_CORS_HEADERS = [
    "Accept",
    "Authorization",
    "Content-Type",
    "Idempotency-Key",
    "X-Request-Id",
    "X-Test-Secret",
    "X-Webhook-Signature",
]


def create_app() -> FastAPI:
    """Create and configure the FastAPI application instance."""
    settings = get_settings()

    application = FastAPI(
        title=settings.app_name,
        version="0.1.0",
        docs_url="/docs",
        redoc_url="/redoc",
    )

    application.add_middleware(NulByteGuardMiddleware)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=ALLOWED_CORS_METHODS,
        allow_headers=ALLOWED_CORS_HEADERS,
        expose_headers=["X-Request-Id"],
    )
    application.add_middleware(RequestIdMiddleware)

    register_exception_handlers(application)
    application.include_router(system_router)
    application.include_router(auth_router)
    application.include_router(products_router)
    application.include_router(promos_router)
    application.include_router(wallet_router)
    application.include_router(orders_router)
    application.include_router(payments_router)
    application.include_router(refunds_router)
    application.include_router(admin_router)
    application.include_router(test_hooks_router)

    return application


app = create_app()
