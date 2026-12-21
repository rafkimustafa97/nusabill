"""Idempotent demo & staging database seed runner for NusaBill (Phase 13).

Seeds:
- 1 ADMIN account, 2 CS accounts, 10 CUSTOMER accounts (with funded wallets)
- 30 realistic digital catalog products (DATA, PULSA, VOUCHER)
- 5 standard promotional codes (active, fixed, expired, quota-exhausted, high min-spend)
- 50 realistic orders distributed across all 10 OrderStatus lifecycle states
"""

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
    """Execute idempotent NusaBill demo seeding and print verification summary."""
    _configure_backend_path()

    from app.core.database import SessionLocal
    from app.services.seed_service import seed_demo_dataset
    from app.services.wallet_service import check_all_wallet_invariants

    with SessionLocal() as db:
        summary = seed_demo_dataset(db)
        inv = check_all_wallet_invariants(db)
        if not inv.ok:
            raise RuntimeError(
                f"Wallet invariant violation detected after demo seed: {inv.violations}"
            )

        print(
            "NusaBill demo seed complete: "
            f"{summary['admins']} admin, {summary['cs_users']} CS, "
            f"{summary['customers']} customers, {summary['products']} products, "
            f"{summary['promos']} promos, {summary['orders_total']} total orders "
            f"({summary['orders_created']} newly created), invariants_ok={inv.ok}."
        )


if __name__ == "__main__":
    main()
