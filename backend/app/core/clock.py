"""Deterministic UTC clock service supporting controllable time offset for tests."""

from datetime import datetime, timedelta, timezone
from threading import Lock


class ClockService:
    """Thread-safe UTC clock with adjustable seconds offset for deterministic testing."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._offset_seconds: int = 0

    @property
    def offset_seconds(self) -> int:
        """Return current clock offset in integer seconds."""
        with self._lock:
            return self._offset_seconds

    def now(self) -> datetime:
        """Return current timezone-aware UTC timestamp shifted by configured offset."""
        with self._lock:
            offset = self._offset_seconds
        return datetime.now(timezone.utc) + timedelta(seconds=offset)

    def advance(self, seconds: int) -> datetime:
        """Move the virtual clock forward (or backward if negative) by `seconds`."""
        with self._lock:
            self._offset_seconds += int(seconds)
            offset = self._offset_seconds
        return datetime.now(timezone.utc) + timedelta(seconds=offset)

    def set_offset(self, seconds: int) -> datetime:
        """Set an exact offset in integer seconds relative to real UTC wall clock."""
        with self._lock:
            self._offset_seconds = int(seconds)
            offset = self._offset_seconds
        return datetime.now(timezone.utc) + timedelta(seconds=offset)

    def reset(self) -> None:
        """Reset virtual clock offset back to real UTC time (0 seconds)."""
        with self._lock:
            self._offset_seconds = 0


clock = ClockService()
