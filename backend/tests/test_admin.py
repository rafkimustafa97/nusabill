"""Phase 9 tests for Admin user management, CS customer search, and immutable audit logs."""

from collections.abc import Generator
from datetime import timedelta
from pathlib import Path
import uuid

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from app.core.clock import clock
from app.core.config import get_settings
from app.core.database import SessionLocal, engine
from app.core.payment_mode import payment_gateway_state
from app.core.security import create_access_token, hash_password
from app.main import create_app
from app.models.billing import AuditLog
from app.models.catalog import Product
from app.models.enums import ProductCategory, UserRole, UserStatus
from app.models.user import RefreshToken, User
from app.models.wallet import Wallet
from app.services.wallet_service import topup_wallet_instant


@pytest.fixture(scope="module", autouse=True)
def ensure_migrated_schema() -> Generator[None, None, None]:
    """Ensure PostgreSQL schema is upgraded to head before Phase 9 tests."""
    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    engine.dispose()
    command.upgrade(cfg, "head")
    yield


@pytest.fixture(autouse=True)
def reset_runtime_state() -> Generator[None, None, None]:
    """Reset virtual clock and payment mode before and after each test."""
    clock.reset()
    payment_gateway_state.reset()
    yield
    clock.reset()
    payment_gateway_state.reset()


@pytest.fixture
def admin_client() -> Generator[TestClient, None, None]:
    """Provide FastAPI TestClient for Admin and Audit Log endpoints."""
    get_settings.cache_clear()
    with TestClient(create_app()) as test_client:
        yield test_client
    get_settings.cache_clear()


def _seed_admin_actors() -> dict[str, object]:
    """Create isolated ADMIN_1, ADMIN_2, CS_1 (no wallet initially), and CUSTOMER_1."""
    suffix = uuid.uuid4().hex[:8].upper()
    with SessionLocal() as db:
        admin_1 = User(
            email=f"adm1.{suffix.lower()}@nusabill.test",
            password_hash=hash_password("AdminPass123"),
            full_name=f"Admin Utama {suffix}",
            role=UserRole.ADMIN,
            status=UserStatus.ACTIVE,
        )
        admin_2 = User(
            email=f"adm2.{suffix.lower()}@nusabill.test",
            password_hash=hash_password("AdminPass123"),
            full_name=f"Admin Kedua {suffix}",
            role=UserRole.ADMIN,
            status=UserStatus.ACTIVE,
        )
        cs_1 = User(
            email=f"cs1.{suffix.lower()}@nusabill.test",
            password_hash=hash_password("StaffPass123"),
            full_name=f"CS Agent {suffix}",
            role=UserRole.CS,
            status=UserStatus.ACTIVE,
        )
        cust_1 = User(
            email=f"cust1.{suffix.lower()}@nusabill.test",
            password_hash=hash_password("CustPass123"),
            full_name=f"Pelanggan 100%_Valid {suffix}",
            role=UserRole.CUSTOMER,
            status=UserStatus.ACTIVE,
        )
        db.add_all([admin_1, admin_2, cs_1, cust_1])
        db.flush()

        wallet_cust = Wallet(user_id=cust_1.id, balance=0)
        db.add(wallet_cust)
        db.commit()

        def _hdr(u: User) -> dict[str, str]:
            tok, _ = create_access_token(u.id, u.role)
            return {"Authorization": f"Bearer {tok}"}

        return {
            "suffix": suffix,
            "admin_1_id": admin_1.id,
            "admin_1_email": admin_1.email,
            "admin_2_id": admin_2.id,
            "cs_1_id": cs_1.id,
            "cust_1_id": cust_1.id,
            "cust_1_email": cust_1.email,
            "admin_1_headers": _hdr(admin_1),
            "admin_2_headers": _hdr(admin_2),
            "cs_1_headers": _hdr(cs_1),
            "cust_1_headers": _hdr(cust_1),
        }


def test_admin_endpoints_strict_rbac_and_cs_customer_directory(
    admin_client: TestClient,
) -> None:
    """Verify ONLY ADMIN can access /admin/* while CS and ADMIN can search GET /customers."""
    ctx = _seed_admin_actors()
    admin_headers = ctx["admin_1_headers"]
    cs_headers = ctx["cs_1_headers"]
    cust_headers = ctx["cust_1_headers"]
    cust_id = ctx["cust_1_id"]
    suffix = str(ctx["suffix"])
    assert isinstance(admin_headers, dict)
    assert isinstance(cs_headers, dict)
    assert isinstance(cust_headers, dict)

    # 1. Anonymous -> 401 UNAUTHORIZED
    for path in ("/admin/users", "/admin/audit-logs", "/customers"):
        unauth = admin_client.get(path)
        assert unauth.status_code == 401
        assert unauth.json()["code"] == "UNAUTHORIZED"

    patch_unauth = admin_client.patch(f"/admin/users/{cust_id}", json={"status": "SUSPENDED"})
    assert patch_unauth.status_code == 401

    # 2. CUSTOMER & CS blocked from all /admin/* endpoints with 403 FORBIDDEN
    for non_admin_hdr in (cust_headers, cs_headers):
        assert admin_client.get("/admin/users", headers=non_admin_hdr).status_code == 403
        assert admin_client.get("/admin/audit-logs", headers=non_admin_hdr).status_code == 403
        assert (
            admin_client.patch(
                f"/admin/users/{cust_id}",
                headers=non_admin_hdr,
                json={"role": "CS"},
            ).status_code
            == 403
        )

    # 3. CUSTOMER blocked from GET /customers (403), while CS gets ONLY CUSTOMER accounts
    assert admin_client.get("/customers", headers=cust_headers).status_code == 403

    cs_search = admin_client.get(
        f"/customers?q=100%25_Valid {suffix}",
        headers=cs_headers,
    )
    assert cs_search.status_code == 200
    cs_data = cs_search.json()
    assert cs_data["total"] == 1
    assert cs_data["items"][0]["id"] == str(cust_id)
    assert cs_data["items"][0]["role"] == "CUSTOMER"
    assert "password_hash" not in cs_data["items"][0]

    # CS searching for Admin's email via /customers returns 0 items (never leaks staff)
    cs_staff_probe = admin_client.get(
        f"/customers?q={ctx['admin_1_email']}",
        headers=cs_headers,
    )
    assert cs_staff_probe.status_code == 200
    assert cs_staff_probe.json()["total"] == 0

    # 4. ADMIN list /admin/users filtering, sanitization, and pagination validation
    adm_list = admin_client.get(
        f"/admin/users?role=ADMIN&status=ACTIVE&q={suffix}",
        headers=admin_headers,
    )
    assert adm_list.status_code == 200
    adm_body = adm_list.json()
    assert adm_body["total"] == 2
    for item in adm_body["items"]:
        assert item["role"] == "ADMIN"
        assert "password_hash" not in item

    bad_page = admin_client.get("/admin/users?page=0", headers=admin_headers)
    assert bad_page.status_code == 422
    assert bad_page.json()["code"] == "VALIDATION_ERROR"


def test_admin_self_protection_suspend_session_revocation_and_wallet_init(
    admin_client: TestClient,
) -> None:
    """Verify self-demotion/self-suspend blocks, refresh token revocation on suspend, and wallet init."""
    ctx = _seed_admin_actors()
    admin_1_id = ctx["admin_1_id"]
    admin_2_id = ctx["admin_2_id"]
    cs_1_id = ctx["cs_1_id"]
    cust_1_id = ctx["cust_1_id"]
    admin_1_headers = ctx["admin_1_headers"]
    assert isinstance(admin_1_headers, dict)

    # 1. Empty PATCH body & unknown user validation
    empty_patch = admin_client.patch(
        f"/admin/users/{cust_1_id}",
        headers=admin_1_headers,
        json={},
    )
    assert empty_patch.status_code == 422
    assert empty_patch.json()["code"] == "VALIDATION_ERROR"

    missing_patch = admin_client.patch(
        f"/admin/users/{uuid.uuid4()}",
        headers=admin_1_headers,
        json={"status": "SUSPENDED"},
    )
    assert missing_patch.status_code == 404
    assert missing_patch.json()["code"] == "NOT_FOUND"

    # 2. Admin CANNOT downgrade their own role (CS or CUSTOMER) OR suspend themselves -> 403 FORBIDDEN
    self_demote_cs = admin_client.patch(
        f"/admin/users/{admin_1_id}",
        headers=admin_1_headers,
        json={"role": "CS"},
    )
    assert self_demote_cs.status_code == 403
    assert self_demote_cs.json()["code"] == "FORBIDDEN"

    self_demote_cust = admin_client.patch(
        f"/admin/users/{admin_1_id}",
        headers=admin_1_headers,
        json={"role": "CUSTOMER"},
    )
    assert self_demote_cust.status_code == 403
    assert self_demote_cust.json()["code"] == "FORBIDDEN"

    self_suspend = admin_client.patch(
        f"/admin/users/{admin_1_id}",
        headers=admin_1_headers,
        json={"status": "SUSPENDED"},
    )
    assert self_suspend.status_code == 403
    assert self_suspend.json()["code"] == "FORBIDDEN"

    # Admin CAN demote a DIFFERENT Admin (admin_2 -> CS)
    peer_demote = admin_client.patch(
        f"/admin/users/{admin_2_id}",
        headers=admin_1_headers,
        json={"role": "CS"},
    )
    assert peer_demote.status_code == 200
    assert peer_demote.json()["role"] == "CS"

    # 3. Changing CS (who had no wallet) -> CUSTOMER initializes zero-balance Wallet row
    with SessionLocal() as db:
        assert db.scalar(select(Wallet).where(Wallet.user_id == cs_1_id)) is None

    cs_to_cust = admin_client.patch(
        f"/admin/users/{cs_1_id}",
        headers=admin_1_headers,
        json={"role": "CUSTOMER"},
    )
    assert cs_to_cust.status_code == 200
    assert cs_to_cust.json()["role"] == "CUSTOMER"

    with SessionLocal() as db:
        created_wallet = db.scalar(select(Wallet).where(Wallet.user_id == cs_1_id))
        assert created_wallet is not None and created_wallet.balance == 0

    # 4. Suspending an active logged-in Customer revokes their refresh tokens & blocks access
    login_resp = admin_client.post(
        "/auth/login",
        json={"email": ctx["cust_1_email"], "password": "CustPass123"},
    )
    assert login_resp.status_code == 200
    cust_access = login_resp.json()["access_token"]
    cust_refresh = login_resp.json()["refresh_token"]

    suspend_resp = admin_client.patch(
        f"/admin/users/{cust_1_id}",
        headers=admin_1_headers,
        json={"status": "SUSPENDED"},
    )
    assert suspend_resp.status_code == 200
    assert suspend_resp.json()["status"] == "SUSPENDED"

    # Active JWT immediately blocked (403 FORBIDDEN) & refresh token revoked in DB
    me_suspended = admin_client.get(
        "/me",
        headers={"Authorization": f"Bearer {cust_access}"},
    )
    assert me_suspended.status_code == 403
    assert me_suspended.json()["code"] == "FORBIDDEN"

    with SessionLocal() as db:
        active_tokens = list(
            db.scalars(
                select(RefreshToken).where(
                    RefreshToken.user_id == cust_1_id,
                    RefreshToken.revoked_at.is_(None),
                )
            ).all()
        )
        assert active_tokens == []

    # Even after reactivating to ACTIVE, the old pre-suspension refresh token stays revoked (401)
    reactivate_resp = admin_client.patch(
        f"/admin/users/{cust_1_id}",
        headers=admin_1_headers,
        json={"status": "ACTIVE"},
    )
    assert reactivate_resp.status_code == 200
    assert reactivate_resp.json()["status"] == "ACTIVE"

    old_refresh_try = admin_client.post(
        "/auth/refresh",
        json={"refresh_token": cust_refresh},
    )
    assert old_refresh_try.status_code == 401
    assert old_refresh_try.json()["code"] == "UNAUTHORIZED"


def test_all_five_audit_categories_filters_and_immutability_enforced(
    admin_client: TestClient,
) -> None:
    """Verify all 5 required audit categories appear in GET /admin/audit-logs and cannot be mutated."""
    ctx = _seed_admin_actors()
    suffix = str(ctx["suffix"])
    admin_1_id = ctx["admin_1_id"]
    cs_1_id = ctx["cs_1_id"]
    cust_1_id = ctx["cust_1_id"]
    cs_headers = ctx["cs_1_headers"]
    cust_headers = ctx["cust_1_headers"]
    assert isinstance(cs_headers, dict)
    assert isinstance(cust_headers, dict)

    window_start = clock.now() - timedelta(seconds=2)

    # Category 1: ADMIN_LOGIN
    adm_login = admin_client.post(
        "/auth/login",
        json={"email": ctx["admin_1_email"], "password": "AdminPass123"},
    )
    assert adm_login.status_code == 200
    admin_headers = {"Authorization": f"Bearer {adm_login.json()['access_token']}"}

    # Category 2: PRODUCT_CREATE & PRODUCT_UPDATE
    prod_create = admin_client.post(
        "/admin/products",
        headers=admin_headers,
        json={
            "sku": f"AUD-PROD-{suffix}",
            "name": "Paket Audit 50K",
            "description": "Produk uji audit",
            "category": "DATA",
            "price": 50_000,
            "validity_days": 30,
            "active": True,
        },
    )
    assert prod_create.status_code == 201
    prod_id = prod_create.json()["id"]

    # Category 3: PROMO_CREATE
    now = clock.now()
    promo_create = admin_client.post(
        "/admin/promos",
        headers=admin_headers,
        json={
            "code": f"AUDPROMO-{suffix}",
            "discount_type": "FIXED",
            "value": 5_000,
            "max_discount": None,
            "min_spend": 10_000,
            "quota": 10,
            "valid_from": (now - timedelta(hours=1)).isoformat(),
            "valid_to": (now + timedelta(days=5)).isoformat(),
            "active": True,
        },
    )
    assert promo_create.status_code == 201
    promo_id = promo_create.json()["id"]

    # Category 4: USER_UPDATE (real change records 1 audit row; duplicate no-op retry adds 0 rows)
    user_patch = admin_client.patch(
        f"/admin/users/{cs_1_id}",
        headers=admin_headers,
        json={"status": "SUSPENDED"},
    )
    assert user_patch.status_code == 200
    noop_patch = admin_client.patch(
        f"/admin/users/{cs_1_id}",
        headers=admin_headers,
        json={"status": "SUSPENDED"},
    )
    assert noop_patch.status_code == 200

    # Category 5: REFUND_APPROVE
    with SessionLocal() as db:
        assert isinstance(cust_1_id, uuid.UUID)
        topup_wallet_instant(db, user_id=cust_1_id, amount=100_000)

    ord_create = admin_client.post(
        "/orders",
        headers=cust_headers,
        json={"items": [{"product_id": prod_id, "qty": 1}]},
    )
    assert ord_create.status_code == 201
    order_id = ord_create.json()["id"]

    ord_pay = admin_client.post(
        f"/orders/{order_id}/pay",
        headers={**cust_headers, "Idempotency-Key": f"aud-pay-{uuid.uuid4()}"},
    )
    assert ord_pay.status_code == 200

    ref_req = admin_client.post(
        f"/orders/{order_id}/refund",
        headers=cust_headers,
        json={"reason": "Uji audit keputusan refund"},
    )
    assert ref_req.status_code == 201
    refund_id = ref_req.json()["id"]

    ref_app = admin_client.post(
        f"/refunds/{refund_id}/approve",
        headers=admin_headers,
        json={"reason": "Disetujui Admin"},
    )
    assert ref_app.status_code == 200

    window_end = clock.now() + timedelta(seconds=2)

    # Query GET /admin/audit-logs for actor=admin_1 within [window_start, window_end]
    logs_resp = admin_client.get(
        "/admin/audit-logs",
        headers=admin_headers,
        params={
            "actor_id": str(admin_1_id),
            "date_from": window_start.isoformat(),
            "date_to": window_end.isoformat(),
            "page_size": 50,
        },
    )
    assert logs_resp.status_code == 200
    logs_data = logs_resp.json()
    recorded_actions = {entry["action"] for entry in logs_data["items"]}
    assert {
        "ADMIN_LOGIN",
        "PRODUCT_CREATE",
        "PROMO_CREATE",
        "USER_UPDATE",
        "REFUND_APPROVE",
    }.issubset(recorded_actions)

    # Verify filter by specific action & entity_id + absence of password_hash in USER_UPDATE snapshot
    user_logs = admin_client.get(
        "/admin/audit-logs",
        headers=admin_headers,
        params={
            "action": "USER_UPDATE",
            "entity_type": "USER",
            "entity_id": str(cs_1_id),
        },
    )
    assert user_logs.status_code == 200
    assert user_logs.json()["total"] == 1
    user_log_entry = user_logs.json()["items"][0]
    assert user_log_entry["before_payload"]["status"] == "ACTIVE"
    assert user_log_entry["after_payload"]["status"] == "SUSPENDED"
    assert "password_hash" not in user_log_entry["before_payload"]
    assert "password_hash" not in user_log_entry["after_payload"]
    sample_log_id = user_log_entry["id"]

    # Invalid date range (`date_from > date_to`) -> 422 VALIDATION_ERROR
    bad_dates = admin_client.get(
        "/admin/audit-logs",
        headers=admin_headers,
        params={
            "date_from": window_end.isoformat(),
            "date_to": window_start.isoformat(),
        },
    )
    assert bad_dates.status_code == 422
    assert bad_dates.json()["code"] == "VALIDATION_ERROR"

    # HTTP immutability: no PUT / PATCH / DELETE endpoints exist for audit logs
    for method in ("put", "patch", "delete"):
        col_resp = getattr(admin_client, method)("/admin/audit-logs", headers=admin_headers)
        assert col_resp.status_code == 405
        assert col_resp.json()["code"] == "METHOD_NOT_ALLOWED"

        item_resp = getattr(admin_client, method)(
            f"/admin/audit-logs/{sample_log_id}",
            headers=admin_headers,
        )
        assert item_resp.status_code in (404, 405)

    # PostgreSQL DB trigger immutability (`trg_audit_logs_immutable`): rejects UPDATE and DELETE
    with SessionLocal() as db:
        with pytest.raises(DBAPIError):
            db.execute(
                text("UPDATE audit_logs SET action = 'TAMPERED' WHERE id = :lid"),
                {"lid": sample_log_id},
            )
        db.rollback()

        with pytest.raises(DBAPIError):
            db.execute(
                text("DELETE FROM audit_logs WHERE id = :lid"),
                {"lid": sample_log_id},
            )
        db.rollback()

        untouched = db.get(AuditLog, uuid.UUID(sample_log_id))
        assert untouched is not None and untouched.action == "USER_UPDATE"
