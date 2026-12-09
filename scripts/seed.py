"""Idempotent database seed runner for NusaBill (30 catalog products + 5 standard promos)."""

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
    """Execute idempotent catalog & promo seeding and report summary."""
    _configure_backend_path()

    from app.core.database import SessionLocal
    from app.services.seed_service import seed_catalog_products, seed_promos

    with SessionLocal() as db:
        seeded_products = seed_catalog_products(db)
        seeded_promos = seed_promos(db)
        print(
            f"NusaBill seed complete: {len(seeded_products)} catalog products and "
            f"{len(seeded_promos)} promos upserted."
        )


if __name__ == "__main__":
    main()
