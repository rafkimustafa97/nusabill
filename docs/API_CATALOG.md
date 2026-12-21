# Katalog Lengkap Endpoint API (`docs/API_CATALOG.md`)

Dokumen ini mendokumentasikan seluruh **`49` endpoint FastAPI** yang terdaftar di `backend/app/api/` beserta ringkasan lapisan proxy BFF Next.js (`frontend/src/app/api/`).

**Konvensi Global API:**
- Base URL Lokal Backend: `http://localhost:8000` (Swagger UI: `/docs`, OpenAPI JSON: `/openapi.json`).
- Semua response sukses maupun error menyertakan header `X-Request-Id`.
- Semua response error memakai format seragam: `{"code": "<ERROR_CODE>", "message": "<string>", "details": {...}}`.
- Autentikasi backend memakai header `Authorization: Bearer <access_token>`.
- Parameter paginasi standar pada seluruh endpoint list: `page` (default `1`, `>= 1`) dan `page_size` (default `20`, `1..100`); respons list berformat `{items, page, page_size, total, total_pages}` (`total_pages = 0` saat `total = 0`).

---

## 1. Sistem & Observabilitas (`2` Endpoint — `app/api/system.py`)

| Method | Path | Role Diizinkan | Request (Query / Body) | Response Sukses | Kemungkinan Error |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/health` | Publik (Anonim) | — | `200`: `{status: "ok", database: "ok"}` | `503 SERVICE_UNAVAILABLE` |
| `GET` | `/version` | Publik (Anonim) | — | `200`: `{git_sha, environment}` | — |

---

## 2. Autentikasi & Profil (`6` Endpoint — `app/api/auth.py`)

| Method | Path | Role Diizinkan | Request (Header / Body) | Response Sukses | Kemungkinan Error |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/auth/register` | Publik (Anonim) | Body: `{email, password, full_name}` *(selalu membuat `CUSTOMER`)* | `201`: `UserMeResponse {id, email, full_name, role, status, created_at}` | `409 CONFLICT` (email duplikat), `422 VALIDATION_ERROR` |
| `POST` | `/auth/login` | Publik (Anonim) | Body: `{email, password}` | `200`: `TokenPairResponse {access_token, refresh_token, token_type: "bearer", expires_in: 900}` | `401 AUTH_INVALID_CREDENTIALS`, `423 AUTH_LOCKED`, `403 FORBIDDEN` (akun `SUSPENDED`), `422 VALIDATION_ERROR` |
| `POST` | `/auth/refresh` | Publik (Token Body) | Body: `{refresh_token}` | `200`: `TokenPairResponse` *(token lama dicabut & dirotasi)* | `401 UNAUTHORIZED` (invalid/revoked/expired/replayed), `403 FORBIDDEN` (`SUSPENDED`), `422 VALIDATION_ERROR` |
| `POST` | `/auth/logout` | Publik (Token Body) | Body: `{refresh_token}` | `200`: `{message: "Logged out successfully."}` *(idempoten)* | `422 VALIDATION_ERROR` |
| `POST` | `/auth/change-password` | `CUSTOMER`, `CS`, `ADMIN` | Bearer Token; Body: `{current_password, new_password}` | `200`: `{message: "Password updated successfully."}` | `401 UNAUTHORIZED`, `401 AUTH_INVALID_CREDENTIALS` (`current_password` salah), `403 FORBIDDEN`, `422 VALIDATION_ERROR` |
| `GET` | `/me` | `CUSTOMER`, `CS`, `ADMIN` | Bearer Token | `200`: `UserMeResponse` | `401 UNAUTHORIZED`, `403 FORBIDDEN` (`SUSPENDED`) |

---

## 3. Katalog Produk (`5` Endpoint — `app/api/products.py`)

| Method | Path | Role Diizinkan | Request (Query / Body) | Response Sukses | Kemungkinan Error |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/products` | `CUSTOMER`, `CS`, `ADMIN` | Query: `q?`, `category?` (`DATA\|PULSA\|VOUCHER`), `min_price?`, `max_price?`, `sort?` (`name\|price_asc\|price_desc`), `page?`, `page_size?` | `200`: `ProductListResponse` *(non-Admin hanya melihat `active=true`)* | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `422 VALIDATION_ERROR` (`min_price > max_price` / nilai negatif / paginasi) |
| `GET` | `/products/{product_id}` | `CUSTOMER`, `CS`, `ADMIN` | Path: `product_id` (UUID) | `200`: `ProductResponse {id, sku, name, description, category, price, validity_days, active, created_at, updated_at}` | `401 UNAUTHORIZED`, `404 NOT_FOUND` (tidak ada, atau `active=false` bagi non-Admin), `422 VALIDATION_ERROR` |
| `POST` | `/admin/products` | `ADMIN` | Body: `{sku, name, description?, category, price, validity_days, active?: true}` | `201`: `ProductResponse` *(+ `PRODUCT_CREATE` audit)* | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `409 CONFLICT` (SKU duplikat), `422 VALIDATION_ERROR` |
| `PUT` | `/admin/products/{product_id}` | `ADMIN` | Path: `product_id`; Body: `{sku, name, description?, category, price, validity_days, active?: true}` | `200`: `ProductResponse` *(+ `PRODUCT_UPDATE` audit)* | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 CONFLICT` (SKU bentrok), `422 VALIDATION_ERROR` |
| `DELETE` | `/admin/products/{product_id}` | `ADMIN` | Path: `product_id` | `200`: `ProductResponse` dengan `active: false` *(soft delete + `PRODUCT_DELETE` audit)* | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `422 VALIDATION_ERROR` |

---

## 4. Admin Kode Promo (`5` Endpoint — `app/api/promos.py`)

| Method | Path | Role Diizinkan | Request (Query / Body) | Response Sukses | Kemungkinan Error |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/admin/promos` | `ADMIN` | Query: `q?`, `active?` (`bool`), `page?`, `page_size?` | `200`: `PromoListResponse` | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `422 VALIDATION_ERROR` |
| `GET` | `/admin/promos/{promo_id}` | `ADMIN` | Path: `promo_id` (UUID) | `200`: `PromoResponse {id, code, discount_type, value, max_discount, min_spend, quota, used, valid_from, valid_to, active, ...}` | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `422 VALIDATION_ERROR` |
| `POST` | `/admin/promos` | `ADMIN` | Body: `{code, discount_type, value, max_discount?, min_spend?: 0, quota, valid_from, valid_to, active?: true}` | `201`: `PromoResponse` *(+ `PROMO_CREATE` audit)* | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `409 CONFLICT` (`code` duplikat), `422 VALIDATION_ERROR` |
| `PUT` | `/admin/promos/{promo_id}` | `ADMIN` | Path: `promo_id`; Body sama dengan `POST` | `200`: `PromoResponse` *(+ `PROMO_UPDATE` audit)* | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 CONFLICT`, `422 VALIDATION_ERROR` (`quota < used`, `bps > 10000`, `FIXED` dgn `max_discount`) |
| `DELETE` | `/admin/promos/{promo_id}` | `ADMIN` | Path: `promo_id` | `200`: `PromoResponse` dengan `active: false` *(+ `PROMO_DELETE` audit)* | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `422 VALIDATION_ERROR` |

---

## 5. Wallet & Buku Besar (`3` Endpoint — `app/api/wallet.py`)

| Method | Path | Role Diizinkan | Request (Header / Query / Body) | Response Sukses | Kemungkinan Error |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/me/wallet` | `CUSTOMER` | — | `200`: `WalletResponse {id, user_id, balance, created_at, updated_at}` | `401 UNAUTHORIZED`, `403 FORBIDDEN` (`CS`/`ADMIN` ditolak) |
| `GET` | `/me/ledger` | `CUSTOMER` | Query: `type?` (`TOPUP\|PURCHASE\|REFUND\|ADJUSTMENT`), `page?`, `page_size?` | `200`: `LedgerListResponse` | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `422 VALIDATION_ERROR` |
| `POST` | `/wallet/topup` | `CUSTOMER` | Header opsional: `Idempotency-Key`; Body: `{amount: StrictInt}` | `200`: `TopupResponse {attempt_id, status: "PAID", amount, fee: 0, wallet_balance, ledger_entry_id, paid_at}` | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `409 IDEMPOTENCY_CONFLICT`, `422 PAYMENT_AMOUNT_OUT_OF_RANGE` (`<10rb`, `>10jt`, atau harian `>20jt` UTC), `422 VALIDATION_ERROR` |

---

## 6. Siklus Order, Promo Order, & Pembayaran (`9` Endpoint — `app/api/orders.py`)

| Method | Path | Role Diizinkan | Request (Header / Query / Body) | Response Sukses | Kemungkinan Error |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/orders` | `CUSTOMER`, `CS`, `ADMIN` | Header opsional: `Idempotency-Key`; Body: `{items: [{product_id, qty, unit_price?, price?}], customer_id?, as_draft?: false}` | `201`: `OrderResponse {id, user_id, created_by, status, subtotal, discount, total, promo_id, expires_at, paid_at, items, ...}` | `401 UNAUTHORIZED`, `403 FORBIDDEN` (`CUSTOMER` isi `customer_id`, atau target customer `SUSPENDED`), `404 NOT_FOUND` (produk nonaktif/tak ada, target customer tak ada), `409 IDEMPOTENCY_CONFLICT`, `422 VALIDATION_ERROR` (`CS`/`ADMIN` tanpa `customer_id`) |
| `GET` | `/orders` | `CUSTOMER`, `CS`, `ADMIN` | Query: `status?`, `date_from?`, `date_to?`, `customer_id?`, `page?`, `page_size?` | `200`: `OrderListResponse` *(`CUSTOMER` hanya order miliknya)* | `401 UNAUTHORIZED`, `403 FORBIDDEN` (`CUSTOMER` filter `customer_id` orang lain), `422 VALIDATION_ERROR` (`date_from > date_to`) |
| `GET` | `/orders/{order_id}` | `CUSTOMER`, `CS`, `ADMIN` | Path: `order_id` | `200`: `OrderResponse` | `401 UNAUTHORIZED`, `404 NOT_FOUND` (tidak ada atau milik customer lain per `BR-07`), `422 VALIDATION_ERROR` |
| `POST` | `/orders/{order_id}/submit` | `CUSTOMER`, `CS`, `ADMIN` | Path: `order_id` | `200`: `OrderResponse` (`status: "PENDING_PAYMENT"`, `expires_at` diset) | `401 UNAUTHORIZED`, `404 NOT_FOUND` (`BR-07`), `409 INVALID_STATE_TRANSITION` (bukan `DRAFT`) |
| `POST` | `/orders/{order_id}/apply-promo` | `CUSTOMER`, `CS`, `ADMIN` | Path: `order_id`; Body: `{code}` | `200`: `OrderResponse` (`promo_id`, `discount`, `total` diperbarui) | `401 UNAUTHORIZED`, `404 NOT_FOUND` (order `BR-07` atau kode promo tidak ada/nonaktif), `409 INVALID_STATE_TRANSITION` (order sudah `PAID`/expired), `422 PROMO_EXPIRED`, `422 PROMO_QUOTA_EXHAUSTED`, `422 PROMO_MIN_SPEND`, `422 VALIDATION_ERROR` |
| `DELETE` | `/orders/{order_id}/promo` | `CUSTOMER`, `CS`, `ADMIN` | Path: `order_id` | `200`: `OrderResponse` (`promo_id: null, discount: 0, total: subtotal`) | `401 UNAUTHORIZED`, `404 NOT_FOUND` (`BR-07`), `409 INVALID_STATE_TRANSITION` |
| `POST` | `/orders/{order_id}/pay` | `CUSTOMER`, `CS`, `ADMIN` | **Header WAJIB:** `Idempotency-Key`; Body opsional: `{note?: str}` | `200`: `OrderPayResponse {order, attempt_id, attempt_status, amount, fee, wallet_balance}` | `401 UNAUTHORIZED`, `404 NOT_FOUND` (`BR-07` atau promo dinonaktifkan), `409 IDEMPOTENCY_CONFLICT`, `409 INSUFFICIENT_BALANCE`, `409 INVALID_STATE_TRANSITION` (bukan `PENDING_PAYMENT` / sudah expired), `422 PROMO_EXPIRED` / `PROMO_QUOTA_EXHAUSTED` / `PROMO_MIN_SPEND`, `422 VALIDATION_ERROR` (`Idempotency-Key` kosong) |
| `POST` | `/orders/{order_id}/cancel` | `CUSTOMER`, `CS`, `ADMIN` | Path: `order_id` | `200`: `OrderResponse` (`status: "CANCELLED"`) | `401 UNAUTHORIZED`, `404 NOT_FOUND` (`BR-07`), `409 INVALID_STATE_TRANSITION` |
| `POST` | `/orders/{order_id}/status` | `CS`, `ADMIN` | Path: `order_id`; Body: `{status: "PROCESSING" \| "COMPLETED"}` | `200`: `OrderResponse` | `401 UNAUTHORIZED`, `403 FORBIDDEN` (`CUSTOMER`), `404 NOT_FOUND`, `409 INVALID_STATE_TRANSITION` (`PAID -> COMPLETED` langsung atau status lain), `422 VALIDATION_ERROR` |

---

## 7. Webhook Pembayaran (`1` Endpoint — `app/api/payments.py`)

| Method | Path | Role / Guard | Request (Header / Body) | Response Sukses | Kemungkinan Error |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/payments/callback` | Webhook HMAC (`X-Webhook-Signature`) | Header: `X-Webhook-Signature` (`HMAC-SHA256(WEBHOOK_SECRET, raw_body)`); Body: `{provider_event_id, attempt_id?, provider_ref?, event_type?: "payment.callback", status, amount?}` *(minimal salah satu `attempt_id` atau `provider_ref` wajib ada)* | `200`: `PaymentCallbackResponse {event_id, provider_event_id, duplicate, processing_result, attempt_id, attempt_status, order_id, order_status}` | `401 WEBHOOK_SIGNATURE_INVALID` *(tetap mencatat `payment_events`)*, `422 VALIDATION_ERROR` |

---

## 8. Invoice & Refund (`6` Endpoint — `app/api/refunds.py`)

| Method | Path | Role Diizinkan | Request (Query / Body) | Response Sukses | Kemungkinan Error |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/orders/{order_id}/invoice` | `CUSTOMER`, `CS`, `ADMIN` | Path: `order_id` | `200` (`text/html`): Dokumen HTML invoice siap cetak (`NB-YYYYMM-XXXXXX`) | `401 UNAUTHORIZED`, `404 NOT_FOUND` (belum dibayar, tidak ada, atau milik customer lain `BR-07`) |
| `POST` | `/orders/{order_id}/refund` | `CUSTOMER`, `CS`, `ADMIN` | Path: `order_id`; Body: `{reason: str}` (`1..1000` karakter non-spasi) | `201`: `RefundResponse {id, order_id, user_id, requested_by, amount, reason, decision_reason, status: "REQUESTED", refund_destination: "WALLET", ...}` | `401 UNAUTHORIZED`, `404 NOT_FOUND` (`BR-07`), `409 REFUND_ALREADY_EXISTS` (masih `REQUESTED`), `409 INVALID_STATE_TRANSITION` (bukan `PAID`/`COMPLETED` atau sudah pernah `REFUND_REJECTED`), `422 REFUND_WINDOW_EXPIRED` (`> 7 hari`), `422 VALIDATION_ERROR` (`total == 0` atau `reason` kosong) |
| `GET` | `/refunds` | `CUSTOMER`, `CS`, `ADMIN` | Query: `status?` (`REQUESTED\|APPROVED\|REJECTED`), `order_id?`, `customer_id?`, `page?`, `page_size?` | `200`: `RefundListResponse` *(`CUSTOMER` hanya refund miliknya)* | `401 UNAUTHORIZED`, `403 FORBIDDEN` (`CUSTOMER` isi `customer_id` orang lain), `422 VALIDATION_ERROR` |
| `GET` | `/refunds/{refund_id}` | `CUSTOMER`, `CS`, `ADMIN` | Path: `refund_id` | `200`: `RefundResponse` | `401 UNAUTHORIZED`, `404 NOT_FOUND` (`BR-07`), `422 VALIDATION_ERROR` |
| `POST` | `/refunds/{refund_id}/approve` | `CS`, `ADMIN` | Path: `refund_id`; Body opsional: `{reason?: str}` | `200`: `RefundResponse` (`status: "APPROVED"`, order `REFUNDED`, wallet dikredit, kuota promo dikembalikan, + `REFUND_APPROVE` audit) | `401 UNAUTHORIZED`, `403 FORBIDDEN` (`CUSTOMER`, atau `decided_by == requested_by` `BR-23`), `403 REFUND_LIMIT_EXCEEDED` (`CS` dgn `amount > 500000`), `404 NOT_FOUND`, `409 INVALID_STATE_TRANSITION` |
| `POST` | `/refunds/{refund_id}/reject` | `CS`, `ADMIN` | Path: `refund_id`; Body **wajib**: `{reason: str}` | `200`: `RefundResponse` (`status: "REJECTED"`, order `REFUND_REJECTED`, + `REFUND_REJECT` audit) | `401 UNAUTHORIZED`, `403 FORBIDDEN` (`CUSTOMER`, atau `decided_by == requested_by` `BR-23`), `404 NOT_FOUND`, `409 INVALID_STATE_TRANSITION`, `422 VALIDATION_ERROR` (`reason` kosong) |

---

## 9. Administrasi, Direktori Customer CS, & Audit Log (`4` Endpoint — `app/api/admin.py`)

| Method | Path | Role Diizinkan | Request (Query / Body) | Response Sukses | Kemungkinan Error |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/admin/users` | `ADMIN` | Query: `role?`, `status?`, `q?`, `page?`, `page_size?` | `200`: `AdminUserListResponse` *(tanpa `password_hash`)* | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `422 VALIDATION_ERROR` |
| `PATCH` | `/admin/users/{user_id}` | `ADMIN` | Path: `user_id`; Body: `{role?, status?}` *(minimal salah satu terisi)* | `200`: `AdminUserResponse` *(+ `USER_UPDATE` audit bila nilai berubah)* | `401 UNAUTHORIZED`, `403 FORBIDDEN` (non-Admin, atau Admin menurunkan role / men-suspend dirinya sendiri), `404 NOT_FOUND`, `422 VALIDATION_ERROR` |
| `GET` | `/admin/audit-logs` | `ADMIN` | Query: `actor_id?`, `action?`, `entity_type?`, `entity_id?`, `date_from?`, `date_to?`, `page?`, `page_size?` | `200`: `AuditLogListResponse` | `401 UNAUTHORIZED`, `403 FORBIDDEN`, `422 VALIDATION_ERROR` (`date_from > date_to`) |
| `GET` | `/customers` | `CS`, `ADMIN` | Query: `q?`, `status?`, `page?`, `page_size?` | `200`: `CustomerSummaryListResponse` *(hanya akun ber-role `CUSTOMER`)* | `401 UNAUTHORIZED`, `403 FORBIDDEN` (`CUSTOMER`), `422 VALIDATION_ERROR` |

---

## 10. Testability Hooks (`8` Endpoint — `app/api/test_hooks.py`)

Seluruh endpoint di bawah ini **hanya aktif** bila `APP_ENV` **bukan** `production` maupun `demo` **DAN** header `X-Test-Secret` cocok dengan `TEST_SECRET`. Jika gagal, semuanya mengembalikan **`404 NOT_FOUND`**.

| Method | Path | Request Body | Response Sukses (`200 OK`) | Kemungkinan Error |
| :---: | :--- | :--- | :--- | :--- |
| `POST` | `/test/reset` | *(Kosong)* | `TestResetResponse` (reset clock/mode/bug-overrides, `TRUNCATE` 14 tabel, seed 3 user + 30 produk + 5 promo) | `404 NOT_FOUND` (guard gagal) |
| `POST` | `/test/seed` | `{users?: [...], promos?: [...], orders?: [...]}` *(minimal 1 tidak kosong)* | `TestSeedResponse {users, promos, orders}` (*invariant-preserving*) | `404 NOT_FOUND`, `409 CONFLICT`, `422 VALIDATION_ERROR` |
| `POST` | `/test/clock` | **Tepat salah satu:** `{offset_seconds: StrictInt}` **ATAU** `{advance_seconds: StrictInt}` | `TestClockResponse {offset_seconds, current_utc}` | `404 NOT_FOUND`, `422 VALIDATION_ERROR` (keduanya diisi atau kosong) |
| `POST` | `/test/run-expiry` | *(Kosong)* | `ExpiryJobResponse {expired_count, expired_order_ids, evaluated_at}` | `404 NOT_FOUND` |
| `POST` | `/test/payment-mode` | `{mode: "success" \| "fail" \| "timeout" \| "delayed-callback"}` | `PaymentModeResponse {mode}` | `404 NOT_FOUND`, `422 VALIDATION_ERROR` |
| `GET` | `/test/invariants` | — | `InvariantsCheckResponse {ok, checked_wallets, violations}` | `404 NOT_FOUND` |
| `GET` | `/test/bugs` | — | `TestBugsResponse {flags, active_flags, env_defaults, runtime_overrides}` | `404 NOT_FOUND` |
| `POST` | `/test/bugs` | `{flags?: {BUG_*: StrictBool}, reset?: StrictBool}` *(minimal `flags` terisi atau `reset: true`)* | `TestBugsResponse` | `404 NOT_FOUND`, `422 VALIDATION_ERROR` (nama flag tak dikenal / string `"true"`) |

---

## 11. Ringkasan Route Handler BFF Frontend Next.js (`5` Route Internal `:3000`)

Digunakan oleh browser/UI Next.js untuk manajemen cookie `httpOnly` (`ADR-017`):
- `POST /api/session/login` -> memanggil `POST /auth/login` + `GET /me`, menyetel cookie `httpOnly` `nusabill_access_token` & `nusabill_refresh_token`.
- `POST /api/session/logout` -> memanggil `POST /auth/logout` dan menghapus kedua cookie `httpOnly`.
- `POST /api/session/refresh` -> memanggil `POST /auth/refresh` + `GET /me` dan memperbarui cookie `httpOnly`.
- `GET /api/session/me` -> memanggil `GET /me` (dengan auto-refresh sekali bila `401`).
- `GET|POST|PUT|PATCH|DELETE /api/backend/[...path]` -> meneruskan request ke FastAPI dengan menyisipkan `Authorization: Bearer` dari cookie `httpOnly` serta meneruskan status, body JSON/HTML, `Idempotency-Key`, dan `X-Request-Id` apa adanya.
