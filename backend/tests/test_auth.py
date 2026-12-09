"""Phase 2 tests for authentication, lockout, clock-aware JWT/refresh rotation, and RBAC."""

from collections.abc import Generator
import uuid

from alembic import command
from alembic.config import Config
from fastapi import Depends
from fastapi.testclient import TestClient
from pathlib import Path
import pytest
from sqlalchemy import select

from app.core.clock import clock
from app.core.database import SessionLocal, engine
from app.core.deps import require_role
from app.core.security import hash_password
from app.main import create_app
from app.models.billing import AuditLog
from app.models.enums import UserRole, UserStatus
from app.models.user import RefreshToken, User
from app.models.wallet import Wallet


@pytest.fixture(scope="module", autouse=True)
def ensure_migrated_schema() -> Generator[None, None, None]:
    """Ensure PostgreSQL schema is upgraded to head for Phase 2 integration tests."""
    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    engine.dispose()
    command.upgrade(cfg, "head")
    yield


@pytest.fixture(autouse=True)
def reset_virtual_clock() -> Generator[None, None, None]:
    """Guarantee every test starts and ends with real UTC clock offset = 0."""
    clock.reset()
    yield
    clock.reset()


@pytest.fixture
def auth_client() -> Generator[TestClient, None, None]:
    """Provide FastAPI TestClient with sample RBAC probe routes mounted."""
    app = create_app()

    @app.get("/_probe/admin-only")
    def probe_admin(user: User = Depends(require_role(UserRole.ADMIN))) -> dict[str, str]:
        return {"role": user.role.value}

    @app.get("/_probe/staff-only")
    def probe_staff(
        user: User = Depends(require_role(UserRole.CS, UserRole.ADMIN)),
    ) -> dict[str, str]:
        return {"role": user.role.value}

    with TestClient(app) as test_client:
        yield test_client


def _unique_email(prefix: str = "user") -> str:
    return f"{prefix}.{uuid.uuid4().hex[:10]}@nusabill.test"


def test_register_creates_customer_and_zero_wallet_and_rejects_duplicate(
    auth_client: TestClient,
) -> None:
    """POST /auth/register normalizes email, creates CUSTOMER + Wallet(0), blocks duplicates."""
    raw_email = f"  Cust.{uuid.uuid4().hex[:8]}@NusaBill.Test  "
    res = auth_client.post(
        "/auth/register",
        json={
            "email": raw_email,
            "password": "Password123",
            "full_name": "  Budi Santoso  ",
        },
    )
    assert res.status_code == 201
    body = res.json()
    assert body["email"] == raw_email.strip().lower()
    assert body["full_name"] == "Budi Santoso"
    assert body["role"] == "CUSTOMER"
    assert body["status"] == "ACTIVE"

    with SessionLocal() as db:
        wallet = db.scalar(select(Wallet).where(Wallet.user_id == uuid.UUID(body["id"])))
        assert wallet is not None
        assert wallet.balance == 0

    # Attempting to sneak a `role` field in register payload is rejected (422 VALIDATION_ERROR)
    sneak_role = auth_client.post(
        "/auth/register",
        json={
            "email": _unique_email("sneak"),
            "password": "Password123",
            "full_name": "Sneaky",
            "role": "ADMIN",
        },
    )
    assert sneak_role.status_code == 422
    assert sneak_role.json()["code"] == "VALIDATION_ERROR"

    # Case-insensitive duplicate registration returns 409 CONFLICT
    dup_res = auth_client.post(
        "/auth/register",
        json={
            "email": raw_email.strip().upper(),
            "password": "Password123",
            "full_name": "Duplicate Budi",
        },
    )
    assert dup_res.status_code == 409
    assert dup_res.json()["code"] == "CONFLICT"


@pytest.mark.parametrize(
    "weak_password",
    [
        "Short1",        # < 8 chars
        "abcdefghij",    # letters only, no digit
        "1234567890",    # digits only, no letter
    ],
)
def test_password_policy_rejects_weak_passwords(
    auth_client: TestClient,
    weak_password: str,
) -> None:
    """Passwords shorter than 8 chars or missing letter/digit return 422 VALIDATION_ERROR."""
    res = auth_client.post(
        "/auth/register",
        json={
            "email": _unique_email("weak"),
            "password": weak_password,
            "full_name": "Weak Pass",
        },
    )
    assert res.status_code == 422
    assert res.json()["code"] == "VALIDATION_ERROR"


def test_login_error_message_does_not_distinguish_wrong_email_vs_wrong_password(
    auth_client: TestClient,
) -> None:
    """Failed login for unknown email and wrong password returns identical 401 response."""
    email = _unique_email("anti-enum")
    auth_client.post(
        "/auth/register",
        json={"email": email, "password": "Password123", "full_name": "Test User"},
    )

    wrong_email_res = auth_client.post(
        "/auth/login",
        json={"email": _unique_email("nonexistent"), "password": "Password123"},
    )
    wrong_pass_res = auth_client.post(
        "/auth/login",
        json={"email": email, "password": "WrongPassword9"},
    )

    assert wrong_email_res.status_code == 401
    assert wrong_pass_res.status_code == 401
    assert wrong_email_res.json() == wrong_pass_res.json()
    assert wrong_pass_res.json() == {
        "code": "AUTH_INVALID_CREDENTIALS",
        "message": "Invalid email or password.",
        "details": {},
    }


def test_lockout_after_5_failures_and_unlock_via_clock_shift(
    auth_client: TestClient,
) -> None:
    """BR-08: 5 consecutive failures lock account 15m (423 AUTH_LOCKED); clock shift unlocks."""
    email = _unique_email("lockout")
    auth_client.post(
        "/auth/register",
        json={"email": email, "password": "Password123", "full_name": "Lock User"},
    )

    # First 4 failures -> 401 AUTH_INVALID_CREDENTIALS
    for _ in range(4):
        res = auth_client.post(
            "/auth/login",
            json={"email": email, "password": "WrongPassword9"},
        )
        assert res.status_code == 401
        assert res.json()["code"] == "AUTH_INVALID_CREDENTIALS"

    # 5th failure -> 423 AUTH_LOCKED
    fifth = auth_client.post(
        "/auth/login",
        json={"email": email, "password": "WrongPassword9"},
    )
    assert fifth.status_code == 423
    assert fifth.json()["code"] == "AUTH_LOCKED"
    assert "locked_until" in fifth.json()["details"]

    # Even with the CORRECT password during the 15-minute window, still 423 AUTH_LOCKED
    clock.advance(14 * 60 + 50)
    still_locked = auth_client.post(
        "/auth/login",
        json={"email": email, "password": "Password123"},
    )
    assert still_locked.status_code == 423
    assert still_locked.json()["code"] == "AUTH_LOCKED"

    # Advance past 15 minutes total -> single wrong attempt starts fresh at 1/5 (401, not 423!)
    clock.advance(20)
    fresh_fail = auth_client.post(
        "/auth/login",
        json={"email": email, "password": "WrongPassword9"},
    )
    assert fresh_fail.status_code == 401
    assert fresh_fail.json()["code"] == "AUTH_INVALID_CREDENTIALS"

    # Successful login resets counter to 0
    ok_login = auth_client.post(
        "/auth/login",
        json={"email": email, "password": "Password123"},
    )
    assert ok_login.status_code == 200
    assert "access_token" in ok_login.json()

    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.email == email))
        assert user is not None
        assert user.failed_login_count == 0
        assert user.locked_until is None


def test_access_token_expiry_refresh_rotation_replay_detection_and_logout(
    auth_client: TestClient,
) -> None:
    """Verify 15m JWT expiry via clock, 7d refresh rotation, replay revocation, and logout."""
    email = _unique_email("session")
    auth_client.post(
        "/auth/register",
        json={"email": email, "password": "Password123", "full_name": "Session User"},
    )
    login_res = auth_client.post(
        "/auth/login",
        json={"email": email, "password": "Password123"},
    )
    assert login_res.status_code == 200
    tokens_1 = login_res.json()
    at_1 = tokens_1["access_token"]
    rt_1 = tokens_1["refresh_token"]

    # GET /me succeeds initially
    me_ok = auth_client.get("/me", headers={"Authorization": f"Bearer {at_1}"})
    assert me_ok.status_code == 200
    assert me_ok.json()["email"] == email

    # Verify raw refresh token is NEVER stored in DB (only 64-char SHA-256 hex digest)
    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.email == email))
        assert user is not None
        stored_rt = db.scalar(select(RefreshToken).where(RefreshToken.user_id == user.id))
        assert stored_rt is not None
        assert stored_rt.token_hash != rt_1
        assert len(stored_rt.token_hash) == 64

    # Shift clock +15m 1s -> AT_1 expires (401 UNAUTHORIZED)
    clock.advance(15 * 60 + 1)
    me_expired = auth_client.get("/me", headers={"Authorization": f"Bearer {at_1}"})
    assert me_expired.status_code == 401
    assert me_expired.json()["code"] == "UNAUTHORIZED"

    # Rotate RT_1 -> gets AT_2 & RT_2
    refresh_res = auth_client.post("/auth/refresh", json={"refresh_token": rt_1})
    assert refresh_res.status_code == 200
    tokens_2 = refresh_res.json()
    at_2 = tokens_2["access_token"]
    rt_2 = tokens_2["refresh_token"]
    assert rt_2 != rt_1

    # Reusing already-rotated RT_1 triggers replay defense: revokes RT_2 as well!
    replay_res = auth_client.post("/auth/refresh", json={"refresh_token": rt_1})
    assert replay_res.status_code == 401
    assert replay_res.json()["code"] == "UNAUTHORIZED"

    rt2_after_replay = auth_client.post("/auth/refresh", json={"refresh_token": rt_2})
    assert rt2_after_replay.status_code == 401
    assert rt2_after_replay.json()["code"] == "UNAUTHORIZED"

    # Fresh login + normal logout revokes token cleanly
    relogin = auth_client.post(
        "/auth/login",
        json={"email": email, "password": "Password123"},
    ).json()
    logout_res = auth_client.post(
        "/auth/logout",
        json={"refresh_token": relogin["refresh_token"]},
    )
    assert logout_res.status_code == 200

    after_logout = auth_client.post(
        "/auth/refresh",
        json={"refresh_token": relogin["refresh_token"]},
    )
    assert after_logout.status_code == 401
    assert after_logout.json()["code"] == "UNAUTHORIZED"

    # Refresh token expiry after 7 days
    relogin_2 = auth_client.post(
        "/auth/login",
        json={"email": email, "password": "Password123"},
    ).json()
    clock.advance(7 * 24 * 3600 + 5)
    expired_rt = auth_client.post(
        "/auth/refresh",
        json={"refresh_token": relogin_2["refresh_token"]},
    )
    assert expired_rt.status_code == 401
    assert expired_rt.json()["code"] == "UNAUTHORIZED"


def test_change_password_verifies_current_updates_hash_and_revokes_sessions(
    auth_client: TestClient,
) -> None:
    """POST /auth/change-password blocks wrong current password and revokes active refresh tokens."""
    email = _unique_email("chgpass")
    auth_client.post(
        "/auth/register",
        json={"email": email, "password": "OldPassword1", "full_name": "Pass Changer"},
    )
    tokens = auth_client.post(
        "/auth/login",
        json={"email": email, "password": "OldPassword1"},
    ).json()
    headers = {"Authorization": f"Bearer {tokens['access_token']}"}

    wrong_curr = auth_client.post(
        "/auth/change-password",
        headers=headers,
        json={"current_password": "WrongOld1", "new_password": "NewPassword2"},
    )
    assert wrong_curr.status_code == 401
    assert wrong_curr.json()["code"] == "AUTH_INVALID_CREDENTIALS"

    weak_new = auth_client.post(
        "/auth/change-password",
        headers=headers,
        json={"current_password": "OldPassword1", "new_password": "onlyletters"},
    )
    assert weak_new.status_code == 422
    assert weak_new.json()["code"] == "VALIDATION_ERROR"

    ok_change = auth_client.post(
        "/auth/change-password",
        headers=headers,
        json={"current_password": "OldPassword1", "new_password": "NewPassword2"},
    )
    assert ok_change.status_code == 200

    # Previous refresh token is now revoked
    old_rt_res = auth_client.post(
        "/auth/refresh",
        json={"refresh_token": tokens["refresh_token"]},
    )
    assert old_rt_res.status_code == 401

    # Old password fails, new password succeeds
    assert (
        auth_client.post(
            "/auth/login",
            json={"email": email, "password": "OldPassword1"},
        ).status_code
        == 401
    )
    assert (
        auth_client.post(
            "/auth/login",
            json={"email": email, "password": "NewPassword2"},
        ).status_code
        == 200
    )


def test_rbac_require_role_401_vs_403_suspended_user_and_admin_login_audit(
    auth_client: TestClient,
) -> None:
    """Verify 401 vs 403 matrix across CUSTOMER/CS/ADMIN, SUSPENDED block, and ADMIN_LOGIN audit."""
    cust_email = _unique_email("rbac-cust")
    cs_email = _unique_email("rbac-cs")
    admin_email = _unique_email("rbac-admin")
    susp_email = _unique_email("rbac-susp")

    with SessionLocal() as db:
        pw_hash = hash_password("Password123")
        cust = User(
            email=cust_email,
            password_hash=pw_hash,
            full_name="Customer",
            role=UserRole.CUSTOMER,
            status=UserStatus.ACTIVE,
        )
        cs_user = User(
            email=cs_email,
            password_hash=pw_hash,
            full_name="CS Agent",
            role=UserRole.CS,
            status=UserStatus.ACTIVE,
        )
        admin = User(
            email=admin_email,
            password_hash=pw_hash,
            full_name="Admin User",
            role=UserRole.ADMIN,
            status=UserStatus.ACTIVE,
        )
        suspended = User(
            email=susp_email,
            password_hash=pw_hash,
            full_name="Suspended User",
            role=UserRole.CUSTOMER,
            status=UserStatus.SUSPENDED,
        )
        db.add_all([cust, cs_user, admin, suspended])
        db.commit()
        admin_id = admin.id
        cust_id = cust.id

    # No token -> 401 UNAUTHORIZED
    no_tok = auth_client.get("/_probe/admin-only")
    assert no_tok.status_code == 401
    assert no_tok.json()["code"] == "UNAUTHORIZED"

    # Malformed token -> 401 UNAUTHORIZED
    bad_tok = auth_client.get(
        "/_probe/admin-only",
        headers={"Authorization": "Bearer not-a-jwt"},
    )
    assert bad_tok.status_code == 401
    assert bad_tok.json()["code"] == "UNAUTHORIZED"

    cust_tok = auth_client.post(
        "/auth/login",
        json={"email": cust_email, "password": "Password123"},
    ).json()["access_token"]
    cs_tok = auth_client.post(
        "/auth/login",
        json={"email": cs_email, "password": "Password123"},
    ).json()["access_token"]
    admin_tok = auth_client.post(
        "/auth/login",
        json={"email": admin_email, "password": "Password123"},
    ).json()["access_token"]

    # CUSTOMER accessing CS/ADMIN or ADMIN route -> 403 FORBIDDEN
    cust_staff = auth_client.get(
        "/_probe/staff-only",
        headers={"Authorization": f"Bearer {cust_tok}"},
    )
    assert cust_staff.status_code == 403
    assert cust_staff.json()["code"] == "FORBIDDEN"

    # CS accessing CS/ADMIN -> 200; CS accessing ADMIN-only -> 403 FORBIDDEN
    cs_staff = auth_client.get(
        "/_probe/staff-only",
        headers={"Authorization": f"Bearer {cs_tok}"},
    )
    assert cs_staff.status_code == 200
    cs_admin = auth_client.get(
        "/_probe/admin-only",
        headers={"Authorization": f"Bearer {cs_tok}"},
    )
    assert cs_admin.status_code == 403
    assert cs_admin.json()["code"] == "FORBIDDEN"

    # ADMIN accessing ADMIN-only -> 200 + ADMIN_LOGIN recorded in audit_logs (BR-10)
    adm_res = auth_client.get(
        "/_probe/admin-only",
        headers={"Authorization": f"Bearer {admin_tok}"},
    )
    assert adm_res.status_code == 200

    with SessionLocal() as db:
        audit_entry = db.scalar(
            select(AuditLog).where(
                AuditLog.actor_id == admin_id,
                AuditLog.action == "ADMIN_LOGIN",
            )
        )
        assert audit_entry is not None

    # Suspended user cannot log in -> 403 FORBIDDEN
    susp_login = auth_client.post(
        "/auth/login",
        json={"email": susp_email, "password": "Password123"},
    )
    assert susp_login.status_code == 403
    assert susp_login.json()["code"] == "FORBIDDEN"

    # Existing valid JWT becomes 403 FORBIDDEN immediately once user is suspended
    with SessionLocal() as db:
        user_to_suspend = db.get(User, cust_id)
        assert user_to_suspend is not None
        user_to_suspend.status = UserStatus.SUSPENDED
        db.commit()

    suspended_me = auth_client.get(
        "/me",
        headers={"Authorization": f"Bearer {cust_tok}"},
    )
    assert suspended_me.status_code == 403
    assert suspended_me.json()["code"] == "FORBIDDEN"
