"""SQLAlchemy 2 database engine, session factory, and Supabase pooler compatibility."""

from collections.abc import Generator
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import Settings, get_settings


class Base(DeclarativeBase):
    """Declarative base for all SQLAlchemy models."""


def build_engine_connect_args(cfg: Settings) -> dict[str, Any]:
    """Return psycopg3 `connect_args`, disabling server-side prepared statements on port 6543.

    Supabase Supavisor / PgBouncer Transaction Mode (port 6543) multiplexes backend connections
    per transaction, which breaks psycopg3's default server-side prepared statement cache.
    """
    parsed = urlsplit(cfg.database_url)
    is_tx_pooler_port = parsed.port == 6543
    if cfg.db_disable_prepared_statements or is_tx_pooler_port:
        return {"prepare_threshold": None}
    return {}


settings = get_settings()

engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,
    connect_args=build_engine_connect_args(settings),
)

SessionLocal = sessionmaker(
    bind=engine,
    autocommit=False,
    autoflush=False,
    expire_on_commit=False,
)


def get_db() -> Generator[Session, None, None]:
    """Yield a transactional database session per HTTP request."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
