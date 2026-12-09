"""Idempotent database seed runner for NusaBill (Phase 3: 30 realistic catalog products)."""

from pathlib import Path
import sys


def _configure_backend_path() -> None:
    """Allow running from container (/app + /scripts/seed.py) or host workspace root."""
    candidates = [
        Path("/app"),
        Path(__file__).resolve().parents[1] / "backend",
    ]
    for path in candidates:
        if (path / "app").is_dir() and str(path) not in sys.path:
            sys.path.insert(0, str(path))


def main() -> None:
    """Execute idempotent catalog seeding and report summary."""
    _configure_backend_path()

    from app.core.database import SessionLocal
    from app.services.seed_service import seed_catalog_products

    with SessionLocal() as db:
        seeded = seed_catalog_products(db)
        print(f"NusaBill seed complete: {len(seeded)} catalog products upserted.")


if __name__ == "__main__":
    main()
