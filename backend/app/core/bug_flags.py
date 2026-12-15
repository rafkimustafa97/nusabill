"""Two-layer feature flag registry (`Base Env` + `Runtime Override`) for Phase 11 bug injection."""

from collections.abc import Mapping
from enum import StrEnum
import threading

from app.core.config import Settings, get_settings


class BugFlag(StrEnum):
    """Core Phase 11 bug injection feature flags (all default OFF)."""

    BUG_DOUBLE_CHARGE = "BUG_DOUBLE_CHARGE"
    BUG_NEGATIVE_BALANCE = "BUG_NEGATIVE_BALANCE"
    BUG_PROMO_EXPIRED_OK = "BUG_PROMO_EXPIRED_OK"
    BUG_IDOR_ORDER = "BUG_IDOR_ORDER"
    BUG_CS_REFUND_LIMIT = "BUG_CS_REFUND_LIMIT"
    BUG_WRONG_ROUNDING = "BUG_WRONG_ROUNDING"
    BUG_SLOW_CATALOG = "BUG_SLOW_CATALOG"
    BUG_STATE_SKIP = "BUG_STATE_SKIP"


_SETTING_FIELD_BY_FLAG: dict[BugFlag, str] = {
    BugFlag.BUG_DOUBLE_CHARGE: "bug_double_charge",
    BugFlag.BUG_NEGATIVE_BALANCE: "bug_negative_balance",
    BugFlag.BUG_PROMO_EXPIRED_OK: "bug_promo_expired_ok",
    BugFlag.BUG_IDOR_ORDER: "bug_idor_order",
    BugFlag.BUG_CS_REFUND_LIMIT: "bug_cs_refund_limit",
    BugFlag.BUG_WRONG_ROUNDING: "bug_wrong_rounding",
    BugFlag.BUG_SLOW_CATALOG: "bug_slow_catalog",
    BugFlag.BUG_STATE_SKIP: "bug_state_skip",
}


class BugFlagRegistry:
    """Thread-safe registry combining container `BUG_*` env defaults with `/test/bugs` overrides.

    Safety & determinism invariants (ADR-016):
    1. When `APP_ENV == "production"`, every flag unconditionally evaluates to `False`.
    2. Runtime overrides set via `POST /test/bugs` sit on top of base environment variables.
    3. `reset_runtime_overrides()` (called by `POST /test/reset`) clears runtime overrides while
       preserving base container `BUG_*` environment variables for CI `mutation-proof` runs.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._runtime_overrides: dict[BugFlag, bool] = {}

    @staticmethod
    def _is_production(settings: Settings) -> bool:
        return settings.app_env.strip().lower() == "production"

    @staticmethod
    def _env_value(settings: Settings, flag: BugFlag) -> bool:
        attr_name = _SETTING_FIELD_BY_FLAG[flag]
        return bool(getattr(settings, attr_name, False))

    def is_enabled(self, flag: BugFlag) -> bool:
        """Return effective boolean state of `flag` (always `False` in production)."""
        settings = get_settings()
        if self._is_production(settings):
            return False

        with self._lock:
            if flag in self._runtime_overrides:
                return self._runtime_overrides[flag]
        return self._env_value(settings, flag)

    def update_overrides(
        self,
        flags: Mapping[BugFlag, bool],
        *,
        reset_existing: bool = False,
    ) -> None:
        """Apply partial runtime flag overrides (optionally clearing prior overrides first)."""
        with self._lock:
            if reset_existing:
                self._runtime_overrides.clear()
            for flag, enabled in flags.items():
                self._runtime_overrides[BugFlag(flag)] = bool(enabled)

    def reset_runtime_overrides(self) -> None:
        """Clear all runtime `/test/bugs` overrides, falling back to base `BUG_*` env values."""
        with self._lock:
            self._runtime_overrides.clear()

    def snapshot(self) -> tuple[dict[str, bool], dict[str, bool], dict[str, bool]]:
        """Return `(effective_flags, env_defaults, runtime_overrides)` in canonical flag order."""
        settings = get_settings()
        is_prod = self._is_production(settings)
        with self._lock:
            overrides_copy = dict(self._runtime_overrides)

        effective: dict[str, bool] = {}
        env_defaults: dict[str, bool] = {}
        for flag in BugFlag:
            env_val = False if is_prod else self._env_value(settings, flag)
            env_defaults[flag.value] = env_val
            if is_prod:
                effective[flag.value] = False
            elif flag in overrides_copy:
                effective[flag.value] = overrides_copy[flag]
            else:
                effective[flag.value] = env_val

        serialized_overrides = {
            flag.value: overrides_copy[flag]
            for flag in BugFlag
            if flag in overrides_copy and not is_prod
        }
        return effective, env_defaults, serialized_overrides


bug_flags = BugFlagRegistry()


def is_bug_enabled(flag: BugFlag) -> bool:
    """Return True iff `flag` is active in the current non-production environment."""
    return bug_flags.is_enabled(flag)
