"""Thread-safe fake payment gateway mode store for deterministic QA simulation."""

from enum import StrEnum
from threading import Lock


class FakePaymentMode(StrEnum):
    """Supported simulation modes for POST /test/payment-mode (Phase 7)."""

    SUCCESS = "success"
    FAIL = "fail"
    TIMEOUT = "timeout"
    DELAYED_CALLBACK = "delayed-callback"


class PaymentGatewayModeStore:
    """Thread-safe in-memory holder for the active fake gateway mode."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._mode: FakePaymentMode = FakePaymentMode.SUCCESS

    def get_mode(self) -> FakePaymentMode:
        """Return currently active fake payment gateway mode."""
        with self._lock:
            return self._mode

    def set_mode(self, mode: FakePaymentMode) -> FakePaymentMode:
        """Update active fake payment gateway mode."""
        with self._lock:
            self._mode = mode
            return self._mode

    def reset(self) -> None:
        """Restore default `success` mode (used by test fixtures and /test/reset)."""
        with self._lock:
            self._mode = FakePaymentMode.SUCCESS


payment_gateway_state = PaymentGatewayModeStore()
