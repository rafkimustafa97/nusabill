#!/usr/bin/env python3
"""TC-SYS-014: OpenAPI 3.1 Contract & Property Fuzzing Runner (Schemathesis).

Strategy (approved in Fase B4-1 plan):
- Resets database to deterministic baseline via `POST /test/reset`.
- Authenticates as baseline `CUSTOMER` so protected business endpoints receive a valid Bearer JWT.
- Excludes `/test/*` hooks from random fuzzing so the fuzzer never scrambles the virtual clock,
  truncates tables mid-run, or toggles `BUG_*` flags while testing business routes.
- Enforces across all 41 business operations:
  1. `not_a_server_error`: 0 HTTP 5xx responses on any generated input.
  2. `error_envelope_contract`: Every 4xx error response strictly conforms to `{code, message, details}`
     and carries a valid `X-Request-Id` header (`docs/SPEC.md` Section 7).
"""

from __future__ import annotations

import os
import re
import sys
from typing import Any

import httpx
import schemathesis


API_BASE_URL = os.environ.get("API_BASE_URL", "http://localhost:8000").rstrip("/")
TEST_SECRET = os.environ.get("TEST_SECRET", "change-me-local-test-secret")
MAX_EXAMPLES = int(os.environ.get("SCHEMATHESIS_MAX_EXAMPLES", "8"))
REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")
RFC7230_HEADER_VAL_RE = re.compile(r"^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$|^$")


def is_rfc7230_wire_safe(case: Any) -> bool:
    """Return True iff generated headers & path params are valid HTTP/1.1 wire tokens (not raw TCP framing errors)."""
    for val in (case.headers or {}).values():
        if isinstance(val, str) and not RFC7230_HEADER_VAL_RE.match(val):
            return False
    for val in (case.path_parameters or {}).values():
        s = str(val)
        if any(ord(ch) < 0x20 or ord(ch) == 0x7F or ch in {"/", "\\", "?"} for ch in s):
            return False
    return True


def verify_response_contract(response: Any, case: Any) -> None:
    """Enforce zero 5xx errors, valid X-Request-Id, OpenAPI schema conformance, and {code, message, details}."""
    status_code = response.status_code
    if status_code >= 500:
        raise AssertionError(
            f"[{case.method} {case.path}] Server error HTTP {status_code}: {response.text[:300]}"
        )

    req_id = response.headers.get("X-Request-Id") or response.headers.get("x-request-id")
    if not req_id or not REQUEST_ID_RE.match(req_id):
        raise AssertionError(
            f"[{case.method} {case.path}] Missing/invalid X-Request-Id header on HTTP {status_code}: {req_id!r}"
        )

    if 200 <= status_code < 300:
        case.validate_response(response)
    elif 400 <= status_code < 500:
        try:
            payload = response.json()
        except Exception as exc:
            raise AssertionError(
                f"[{case.method} {case.path}] HTTP {status_code} did not return valid JSON: {response.text[:200]}"
            ) from exc

        if not isinstance(payload, dict) or sorted(payload.keys()) != ["code", "details", "message"]:
            raise AssertionError(
                f"[{case.method} {case.path}] HTTP {status_code} violated {{code, message, details}} envelope: {payload!r}"
            )
        if not isinstance(payload["code"], str) or not payload["code"]:
            raise AssertionError(f"Invalid error.code on HTTP {status_code}: {payload!r}")
        if not isinstance(payload["message"], str) or not payload["message"].strip():
            raise AssertionError(f"Invalid error.message on HTTP {status_code}: {payload!r}")
        if not isinstance(payload["details"], dict):
            raise AssertionError(f"Invalid error.details on HTTP {status_code}: {payload!r}")


def prepare_baseline_and_token() -> str:
    """Reset test database and obtain a fresh CUSTOMER access token."""
    with httpx.Client(base_url=API_BASE_URL, timeout=15.0) as client:
        reset_res = client.post("/test/reset", headers={"X-Test-Secret": TEST_SECRET})
        if reset_res.status_code != 200:
            raise RuntimeError(
                f"POST /test/reset failed ({reset_res.status_code}): {reset_res.text}"
            )
        login_res = client.post(
            "/auth/login",
            json={"email": "customer@nusabill.test", "password": "Password123"},
        )
        if login_res.status_code != 200:
            raise RuntimeError(
                f"Baseline login failed ({login_res.status_code}): {login_res.text}"
            )
        return str(login_res.json()["access_token"])


def main() -> int:
    print(f"[TC-SYS-014] Loading OpenAPI schema from {API_BASE_URL}/openapi.json ...")
    if hasattr(schemathesis, "experimental") and hasattr(
        schemathesis.experimental, "OPEN_API_3_1"
    ):
        schemathesis.experimental.OPEN_API_3_1.enable()

    access_token = prepare_baseline_and_token()
    schema = schemathesis.from_uri(f"{API_BASE_URL}/openapi.json")

    tested_operations = 0
    total_cases = 0

    from hypothesis import HealthCheck, Phase, settings as hyp_settings

    for result in schema.get_all_operations():
        operation = result.ok()
        if operation.path.startswith("/test/"):
            continue

        tested_operations += 1
        strategy = operation.as_strategy()

        @hyp_settings(
            max_examples=MAX_EXAMPLES,
            deadline=None,
            suppress_health_check=list(HealthCheck),
            phases=[Phase.generate],
        )
        def _run_case(case: Any) -> None:
            nonlocal total_cases
            from hypothesis import assume

            assume(is_rfc7230_wire_safe(case))
            headers = dict(case.headers or {})
            if operation.path not in {
                "/auth/login",
                "/auth/register",
                "/auth/logout",
                "/auth/change-password",
                "/payments/callback",
            }:
                headers.setdefault("Authorization", f"Bearer {access_token}")
            response = case.call(base_url=API_BASE_URL, headers=headers, timeout=10.0)
            verify_response_contract(response, case)
            total_cases += 1

        from hypothesis import given

        given(case=strategy)(_run_case)()

    # Restore clean baseline after fuzzing
    prepare_baseline_and_token()
    print(
        f"[TC-SYS-014] PASSED: Fuzzed {tested_operations} business operations "
        f"({total_cases} generated cases), 0 HTTP 5xx, 100% error envelopes valid."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
