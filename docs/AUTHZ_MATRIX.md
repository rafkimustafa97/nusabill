# Matriks Otorisasi & Kontrol Akses (`docs/AUTHZ_MATRIX.md`)

Dokumen ini memetakan perilaku autentikasi dan otorisasi aktual pada seluruh **`49` endpoint FastAPI** ([`docs/API_CATALOG.md`](./API_CATALOG.md)) serta **`16` rute halaman UI Next.js** ([`docs/UI_FLOWS.md`](./UI_FLOWS.md)) untuk setiap profil pemanggil:
- **`Anonim`**: Tanpa header `Authorization: Bearer <token>` (atau tanpa cookie `httpOnly` `nusabill_access_token` di UI).
- **`CUSTOMER (Sendiri)`**: Role `CUSTOMER` berstatus `ACTIVE` mengakses resource miliknya sendiri (`user_id == current_user.id`).
- **`CUSTOMER (Orang Lain)`**: Role `CUSTOMER` mencoba mengakses/memodifikasi resource milik `CUSTOMER` lain (anti-IDOR `BR-07`).
- **`CS`**: Role `CS` berstatus `ACTIVE`.
- **`ADMIN`**: Role `ADMIN` berstatus `ACTIVE`.

---

## 1. Aturan Global Autentikasi, Status Akun, & Anti-IDOR

1. **Token Hilang / Rusak / Kedaluwarsa (`exp <= clock.now()`) / Tipe Salah:** Mengembalikan **`401 UNAUTHORIZED`**.
2. **Akun `status = "SUSPENDED"`:** Menolak login, refresh token, maupun request Bearer aktif dengan **`403 FORBIDDEN`**.
3. **Lockout Brute-Force (`BR-08`):** Kegagalan login ke-5 berturut-turut mengunci akun selama `15 menit` (`locked_until = clock.now() + 15m`) dan mengembalikan **`423 AUTH_LOCKED`** (termasuk bila password benar dikirim selama masa kunci belum habis).
4. **Anti-IDOR (`BR-07`):**
   - Akses **by-ID** (`/orders/{id}*`, `/orders/{id}/invoice`, `/refunds/{id}`) oleh `CUSTOMER` terhadap resource milik customer lain selalu disamarkan menjadi **`404 NOT_FOUND`** (kecuali pada `GET /orders/{id}` bila flag `BUG_IDOR_ORDER` sengaja diaktifkan).
   - Filter **koleksi** (`GET /orders?customer_id=<other>`, `GET /refunds?customer_id=<other>`) atau pengiriman field `customer_id` pada `POST /orders` oleh `CUSTOMER` ditolak dengan **`403 FORBIDDEN`**.
5. **Segregation of Duties (`BR-23`):** Pada `POST /refunds/{id}/approve` dan `POST /refunds/{id}/reject`, apabila `current_user.id == refund.requested_by`, sistem menolak dengan **`403 FORBIDDEN`** baik bagi `CS` maupun `ADMIN` (dijaga pula di DB oleh `ck_refunds_decider_not_requester`).

---

## 2. Matriks Otorisasi Endpoint Backend (`49` Endpoint)

### 2.1 Sistem & Autentikasi (`8` Endpoint)

| # | Method & Path | Anonim | `CUSTOMER` | `CS` | `ADMIN` | Catatan Kontrak |
|---:|---|---|---|---|---|---|
| 1 | `GET /health` | `200` (`503` bila DB mati) | `200` | `200` | `200` | Publik |
| 2 | `GET /version` | `200` | `200` | `200` | `200` | Publik (`{git_sha, environment}`) |
| 3 | `POST /auth/register` | `201` (`409 CONFLICT` email duplikat) | `201` | `201` | `201` | Publik; selalu membuat `CUSTOMER` (`ACTIVE`) + `wallets(balance=0)` |
| 4 | `POST /auth/login` | `200` / `401 AUTH_INVALID_CREDENTIALS` / `423 AUTH_LOCKED` / `403 FORBIDDEN` (`SUSPENDED`) | `200` | `200` | `200` *(+ `ADMIN_LOGIN` audit)* | Constant-time anti-enumeration (`IMP-02`) |
| 5 | `POST /auth/refresh` | `200` (body `refresh_token` valid) / `401 UNAUTHORIZED` / `403 FORBIDDEN` (`SUSPENDED`) | `200` | `200` | `200` | Replay token lama mencabut semua sesi user (`IMP-03`) |
| 6 | `POST /auth/logout` | `200` (body `refresh_token`, idempoten) | `200` | `200` | `200` | Mengisi `revoked_at` |
| 7 | `POST /auth/change-password` | `401 UNAUTHORIZED` | `200` (diri sendiri) | `200` (diri sendiri) | `200` (diri sendiri) | `401 AUTH_INVALID_CREDENTIALS` bila `current_password` salah; mencabut semua refresh token (`IMP-04`) |
| 8 | `GET /me` | `401 UNAUTHORIZED` | `200` | `200` | `200` | Profil pemilik Bearer JWT |

### 2.2 Katalog Produk & Admin Promo (`10` Endpoint)

| # | Method & Path | Anonim | `CUSTOMER` | `CS` | `ADMIN` | Catatan Visibilitas |
|---:|---|---|---|---|---|---|
| 9 | `GET /products` | `401 UNAUTHORIZED` | `200` (hanya `active=true`) | `200` (hanya `active=true`) | `200` (`active=true` & `false`) | `CUSTOMER`/`CS` tidak pernah melihat produk nonaktif |
| 10 | `GET /products/{product_id}` | `401 UNAUTHORIZED` | `200` aktif / `404` nonaktif | `200` aktif / `404` nonaktif | `200` (aktif & nonaktif) | `404 NOT_FOUND` bagi non-Admin bila `active=false` |
| 11 | `POST /admin/products` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `201` (`409 CONFLICT` SKU duplikat) | Khusus `ADMIN` (`PRODUCT_CREATE` audit) |
| 12 | `PUT /admin/products/{product_id}` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` | Khusus `ADMIN` (`PRODUCT_UPDATE` audit) |
| 13 | `DELETE /admin/products/{product_id}` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (soft-delete `active=false`) | Khusus `ADMIN` (`PRODUCT_DELETE` audit) |
| 14 | `GET /admin/promos` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` | Khusus `ADMIN` |
| 15 | `GET /admin/promos/{promo_id}` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (`404` bila tak ada) | Khusus `ADMIN` |
| 16 | `POST /admin/promos` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `201` (`409 CONFLICT` kode duplikat) | Khusus `ADMIN` (`PROMO_CREATE` audit) |
| 17 | `PUT /admin/promos/{promo_id}` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` | Khusus `ADMIN` (`PROMO_UPDATE` audit) |
| 18 | `DELETE /admin/promos/{promo_id}` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (soft-delete `active=false`) | Khusus `ADMIN` (`PROMO_DELETE` audit) |

### 2.3 Wallet & Buku Besar (`3` Endpoint)

| # | Method & Path | Anonim | `CUSTOMER` | `CS` | `ADMIN` | Catatan |
|---:|---|---|---|---|---|---|
| 19 | `GET /me/wallet` | `401` | `200` (milik sendiri) | `403 FORBIDDEN` | `403 FORBIDDEN` | Hanya `CUSTOMER` yang punya wallet (`SPEC.md` §2) |
| 20 | `GET /me/ledger` | `401` | `200` (milik sendiri) | `403 FORBIDDEN` | `403 FORBIDDEN` | Filter `type`: `TOPUP`, `PURCHASE`, `REFUND`, `ADJUSTMENT` |
| 21 | `POST /wallet/topup` | `401` | `200` (`422 PAYMENT_AMOUNT_OUT_OF_RANGE` bila di luar batas `BR-18`) | `403 FORBIDDEN` | `403 FORBIDDEN` | `Rp10.000..Rp10.000.000`/tx, maks `Rp20.000.000`/hari UTC |

### 2.4 Siklus Order, Promo Order, Pembayaran, & Webhook (`10` Endpoint)

| # | Method & Path | Anonim | `CUSTOMER (Sendiri)` | `CUSTOMER (Orang Lain)` | `CS` | `ADMIN` | Catatan Otorisasi |
|---:|---|---|---|---|---|---|---|
| 22 | `POST /orders` | `401` | `201` (tanpa `customer_id`; `403` bila kirim `customer_id`) | `403 FORBIDDEN` (bila kirim `customer_id`) | `201` (wajib `customer_id` `CUSTOMER` `ACTIVE`) | `201` (wajib `customer_id` `CUSTOMER` `ACTIVE`) | `CS`/`ADMIN` tanpa `customer_id` -> `422`; target bukan `CUSTOMER` -> `404`; target `SUSPENDED` -> `403` (`IMP-07`) |
| 23 | `GET /orders` | `401` | `200` (hanya milik sendiri) | `403 FORBIDDEN` (bila `?customer_id=<other>`) | `200` (semua order) | `200` (semua order) | Isolasi daftar `BR-07` |
| 24 | `GET /orders/{order_id}` | `401` | `200` | `404 NOT_FOUND` | `200` | `200` | Anti-IDOR `BR-07` (disasar `BUG_IDOR_ORDER`) |
| 25 | `POST /orders/{order_id}/submit` | `401` | `200` | `404 NOT_FOUND` | `200` | `200` | `DRAFT -> PENDING_PAYMENT` (`+15m`) |
| 26 | `POST /orders/{order_id}/apply-promo` | `401` | `200` | `404 NOT_FOUND` | `200` | `200` | Diizinkan pada `DRAFT` & `PENDING_PAYMENT` aktif |
| 27 | `DELETE /orders/{order_id}/promo` | `401` | `200` | `404 NOT_FOUND` | `200` | `200` | Diizinkan pada `DRAFT` & `PENDING_PAYMENT` aktif |
| 28 | `POST /orders/{order_id}/pay` | `401` | `200` | `404 NOT_FOUND` | `200` (mendebit wallet pemilik order) | `200` (mendebit wallet pemilik order) | Wajib header `Idempotency-Key` |
| 29 | `POST /orders/{order_id}/cancel` | `401` | `200` | `404 NOT_FOUND` | `200` | `200` | Dari `DRAFT` atau `PENDING_PAYMENT` belum expired |
| 30 | `POST /orders/{order_id}/status` | `401` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (`PROCESSING` / `COMPLETED`) | `200` (`PROCESSING` / `COMPLETED`) | Khusus staf `CS` & `ADMIN` |
| 31 | `POST /payments/callback` | `200` (HMAC valid) / `401 WEBHOOK_SIGNATURE_INVALID` | Non-JWT (HMAC `X-Webhook-Signature`) | Non-JWT (HMAC `X-Webhook-Signature`) | Non-JWT (HMAC `X-Webhook-Signature`) | Non-JWT (HMAC `X-Webhook-Signature`) | Signature salah tetap dicatat di `payment_events` (`BR-13`) |

### 2.5 Invoice & Refund (`6` Endpoint)

| # | Method & Path | Anonim | `CUSTOMER (Sendiri)` | `CUSTOMER (Orang Lain)` | `CS` | `ADMIN` | Catatan Otorisasi & Plafon |
|---:|---|---|---|---|---|---|---|
| 32 | `GET /orders/{order_id}/invoice` | `401` | `200` (`text/html` bila sudah lunas; `404` bila belum) | `404 NOT_FOUND` | `200` (`404` bila belum lunas) | `200` (`404` bila belum lunas) | Nomor `NB-YYYYMM-XXXXXX` |
| 33 | `POST /orders/{order_id}/refund` | `401` | `201` (`requested_by = customer`) | `404 NOT_FOUND` | `201` (`requested_by = cs`) | `201` (`requested_by = admin`) | Dari `PAID`/`COMPLETED`, `total > 0`, `<= 7 hari` (`422 REFUND_WINDOW_EXPIRED` bila lewat) |
| 34 | `GET /refunds` | `401` | `200` (hanya milik sendiri) | `403 FORBIDDEN` (bila `?customer_id=<other>`) | `200` (semua) | `200` (semua) | Isolasi koleksi `BR-07` |
| 35 | `GET /refunds/{refund_id}` | `401` | `200` | `404 NOT_FOUND` | `200` | `200` | Anti-IDOR `BR-07` |
| 36 | `POST /refunds/{refund_id}/approve` | `401` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` bila `amount <= 500_000` & `decided_by != requested_by`; `403 REFUND_LIMIT_EXCEEDED` bila `> 500_000`; `403 FORBIDDEN` bila pengaju sendiri | `200` tanpa batas nominal bila `decided_by != requested_by`; `403 FORBIDDEN` bila pengaju sendiri | Kombinasi `BR-06` + `BR-23` |
| 37 | `POST /refunds/{refund_id}/reject` | `401` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (tanpa batas nominal, wajib `reason`, `decided_by != requested_by`; `403 FORBIDDEN` bila pengaju sendiri) | `200` (wajib `reason`, `decided_by != requested_by`; `403 FORBIDDEN` bila pengaju sendiri) | `CS` bebas me-reject nominal `> Rp500.000` (`ADR-012`) |

### 2.6 Direktori Pelanggan CS, Manajemen User Admin, & Audit Log (`4` Endpoint)

| # | Method & Path | Anonim | `CUSTOMER` | `CS` | `ADMIN` | Catatan |
|---:|---|---|---|---|---|---|
| 38 | `GET /customers` | `401` | `403 FORBIDDEN` | `200` | `200` | Hanya menampilkan user ber-role `CUSTOMER` |
| 39 | `GET /admin/users` | `401` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` | Khusus `ADMIN` (tanpa `password_hash`) |
| 40 | `PATCH /admin/users/{user_id}` | `401` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (`403 FORBIDDEN` bila menurunkan role atau men-`SUSPENDED` diri sendiri) | Anti-self-lockout `ADR-013` (`IMP-05`) |
| 41 | `GET /admin/audit-logs` | `401` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` | Khusus `ADMIN` (append-only `BR-10`) |

### 2.7 Testability Hooks & Bug Injection (`8` Endpoint)

Seluruh endpoint `/test/*` (`POST /test/reset`, `POST /test/seed`, `POST /test/clock`, `POST /test/run-expiry`, `POST /test/payment-mode`, `GET /test/invariants`, `GET /test/bugs`, `POST /test/bugs`) diperiksa oleh `require_test_access`:
- Bila `APP_ENV in {"production", "demo"}` **ATAU** header `X-Test-Secret` hilang/salah -> selalu **`404 NOT_FOUND`** (tidak pernah `401`/`403`).
- Bila environment uji (`development`/`test`/`ci`) & `X-Test-Secret` cocok -> **`200 OK`**.

---

## 3. Matriks RBAC Rute Halaman UI Next.js (`16` Rute)

Sesuai `ADR-017` & [`docs/UI_FLOWS.md`](./UI_FLOWS.md), user yang sudah login namun membuka URL milik role lain ditampilkan halaman **`403 FORBIDDEN` eksplisit** (`data-testid="forbidden-page-view"`, bukan redirect diam-diam).

| # | URL Halaman | Anonim | `CUSTOMER` | `CS` | `ADMIN` |
|---:|---|---|---|---|---|
| 1 | `/` | Redirect `/login` | Redirect `/catalog` | Redirect `/cs/customers` | Redirect `/admin/products` |
| 2 | `/login` | `200` Form Login | Redirect `/catalog` | Redirect `/cs/customers` | Redirect `/admin/products` |
| 3 | `/register` | `200` Form Register | `200` Form Register | `200` Form Register | `200` Form Register |
| 4 | `/catalog` | Redirect `/login` | **Diizinkan** | **Halaman 403 (`forbidden-page-view`)** | **Halaman 403 (`forbidden-page-view`)** |
| 5 | `/catalog/[id]` | Redirect `/login` | **Diizinkan** (`404` bila produk nonaktif) | **Halaman 403 (`forbidden-page-view`)** | **Halaman 403 (`forbidden-page-view`)** |
| 6 | `/orders` | Redirect `/login` | **Diizinkan** | **Halaman 403 (`forbidden-page-view`)** | **Halaman 403 (`forbidden-page-view`)** |
| 7 | `/orders/[id]` | Redirect `/login` | **Diizinkan** (milik sendiri; `404` milik orang lain `BR-07`) | **Diizinkan** (semua order) | **Diizinkan** (semua order) |
| 8 | `/wallet` | Redirect `/login` | **Diizinkan** | **Halaman 403 (`forbidden-page-view`)** | **Halaman 403 (`forbidden-page-view`)** |
| 9 | `/refunds` | Redirect `/login` | **Diizinkan** | **Halaman 403 (`forbidden-page-view`)** | **Halaman 403 (`forbidden-page-view`)** |
| 10 | `/cs/customers` | Redirect `/login` | **Halaman 403 (`forbidden-page-view`)** | **Diizinkan** | **Diizinkan** |
| 11 | `/cs/orders` | Redirect `/login` | **Halaman 403 (`forbidden-page-view`)** | **Diizinkan** | **Diizinkan** |
| 12 | `/cs/refunds` | Redirect `/login` | **Halaman 403 (`forbidden-page-view`)** | **Diizinkan** (approve `<= Rp500rb`) | **Diizinkan** (approve tanpa batas) |
| 13 | `/admin/products` | Redirect `/login` | **Halaman 403 (`forbidden-page-view`)** | **Halaman 403 (`forbidden-page-view`)** | **Diizinkan** |
| 14 | `/admin/promos` | Redirect `/login` | **Halaman 403 (`forbidden-page-view`)** | **Halaman 403 (`forbidden-page-view`)** | **Diizinkan** |
| 15 | `/admin/users` | Redirect `/login` | **Halaman 403 (`forbidden-page-view`)** | **Halaman 403 (`forbidden-page-view`)** | **Diizinkan** |
| 16 | `/admin/audit-logs` | Redirect `/login` | **Halaman 403 (`forbidden-page-view`)** | **Halaman 403 (`forbidden-page-view`)** | **Diizinkan** |
