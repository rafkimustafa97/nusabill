# Katalog Kode Error (ERROR_CODES) — NusaBill (Tahap A)

Seluruh respons error dari backend FastAPI NusaBill dibungkus secara konsisten oleh exception handler global di `backend/app/core/exceptions.py` dalam format JSON standar (`docs/SPEC.md` Bagian 7):

```json
{
  "code": "KODE_ERROR_HURUF_BESAR",
  "message": "Pesan penjelasan singkat yang dapat dibaca manusia.",
  "details": {}
}
```

- `code`: Konstanta string stabil dari `backend/app/core/error_codes.py` (`ErrorCode`).
- `message`: Penjelasan manusiawi (bahasa Inggris/netral teknis).
- `details`: Objek JSON (`dict`) berisi konteks terstruktur (mis. field yang gagal validasi, saldo saat ini, status saat ini, atau batas nominal). Selalu bertipe objek (`{}` bila tidak ada metadata tambahan).

---

## 1. Ringkasan Seluruh Kode Error (`23` Kode di `ErrorCode`)

Terdapat **21 kode error aktif di Tahap A** dan **2 kode error yang sudah dideklarasikan sesuai `SPEC.md` Bagian 7 namun dicadangkan untuk Tahap C** (`PAYMENT_METHOD_DISABLED`, `PAYMENT_AMOUNT_OUT_OF_RANGE`).

| # | `code` | HTTP Status | Status Tahap A | Kategori |
|---:|---|---:|---|---|
| 1 | `VALIDATION_ERROR` | `422` | Aktif | Validasi Input / Skema |
| 2 | `INTERNAL_ERROR` | `500` / `503` | Aktif | Sistem & Infrastruktur |
| 3 | `INVALID_CREDENTIALS` | `401` | Aktif | Autentikasi |
| 4 | `UNAUTHORIZED` | `401` | Aktif | Autentikasi |
| 5 | `ACCOUNT_INACTIVE` | `403` | Aktif | Autentikasi / Status Akun |
| 6 | `FORBIDDEN` | `403` | Aktif | Otorisasi (RBAC / SoD) |
| 7 | `NOT_FOUND` | `404` | Aktif | Resource / Anti-IDOR / Test Guard |
| 8 | `EMAIL_ALREADY_REGISTERED` | `409` | Aktif | Registrasi Akun |
| 9 | `SKU_ALREADY_EXISTS` | `409` | Aktif | Katalog Produk |
| 10 | `PRODUCT_INACTIVE` | `409` | Aktif | Pembuatan Order |
| 11 | `PROMO_CODE_ALREADY_EXISTS` | `409` | Aktif | Manajemen Promo |
| 12 | `PROMO_NOT_APPLICABLE` | `409` | Aktif | Evaluasi Promo pada Order |
| 13 | `PROMO_EXPIRED` | `409` | Aktif | Evaluasi Promo pada Order |
| 14 | `PROMO_QUOTA_EXCEEDED` | `409` | Aktif | Evaluasi / Pembayaran Promo |
| 15 | `TOPUP_LIMIT_EXCEEDED` | `422` | Aktif | Wallet Top-Up |
| 16 | `INSUFFICIENT_BALANCE` | `409` | Aktif | Pembayaran Wallet |
| 17 | `ORDER_EXPIRED` | `409` | Aktif | Pembayaran Order |
| 18 | `INVALID_STATE_TRANSITION` | `409` | Aktif | Mesin Status (Order / Payment / Refund) |
| 19 | `IDEMPOTENCY_CONFLICT` | `409` | Aktif | Idempotensi (`topup`, `orders`, `pay`) |
| 20 | `WEBHOOK_SIGNATURE_INVALID` | `401` | Aktif | Keamanan Webhook Pembayaran |
| 21 | `REFUND_WINDOW_EXPIRED` | `409` | Aktif | Pengajuan Refund |
| 22 | `REFUND_ALREADY_EXISTS` | `409` | Aktif | Pengajuan Refund |
| 23 | `REFUND_LIMIT_EXCEEDED` | `403` | Aktif | Persetujuan Refund oleh CS |
| 24 | `PAYMENT_METHOD_DISABLED` | `409` | *Cadangan Tahap C* | Multi-Metode Pembayaran (`BR-17`) |
| 25 | `PAYMENT_AMOUNT_OUT_OF_RANGE` | `422` | *Cadangan Tahap C* | Batas Min/Max per Metode (`BR-17`) |

*(Catatan: `VALIDATION_ERROR` dan `INTERNAL_ERROR` adalah 2 kode fondasi framework di luar 23 kode domain bisnis pada `SPEC.md` Bagian 7, sehingga total konstanta di `ErrorCode` berjumlah `25` konstanta: `23` aktif di Tahap A + `2` cadangan Tahap C).*

---

## 2. Spesifikasi Rinci Kondisi Pemicu & Struktur `details`

### 2.1 Fondasi Framework & Infrastruktur

#### `VALIDATION_ERROR` (`422 Unprocessable Entity`)
- **Kapan muncul:**
  1. Payload JSON, query string, path UUID, atau header wajib (`Idempotency-Key` pada `POST /orders/{id}/pay`) gagal melewati validasi Pydantic v2 / FastAPI (`RequestValidationError`).
  2. `CS` atau `ADMIN` memanggil `POST /orders` tanpa menyertakan `customer_id`.
  3. Aturan domain input seperti `valid_until <= valid_from` atau `PERCENT` promo `value > 10000` bps (`> 100%`).
- **Struktur `details`:**
  - Dari Pydantic/FastAPI: `{"errors": [{"loc": ["body", "items"], "msg": "...", "type": "..."}]}`
  - Dari validasi domain eksplisit: objek field spesifik, mis. `{"field": "customer_id"}` atau `{"valid_from": "...", "valid_until": "..."}`.

#### `INTERNAL_ERROR` (`500 Internal Server Error` / `503 Service Unavailable`)
- **Kapan muncul:**
  1. `GET /health` saat query `SELECT 1` ke PostgreSQL gagal (`503`, `details: {"database": "down"}`).
  2. Exception Python tak terduga yang tertangkap fallback handler global (`500`, `details: {}` tanpa membocorkan stack trace internal).

---

### 2.2 Autentikasi, Akun, & Otorisasi

#### `INVALID_CREDENTIALS` (`401 Unauthorized`)
- **Kapan muncul:**
  1. `POST /auth/login` dengan email tidak terdaftar atau password salah (pesan disamakan untuk mencegah enumerasi email).
  2. `POST /auth/change-password` saat `current_password` tidak cocok dengan hash password aktif user.
- **Struktur `details`:** `{}`.

#### `UNAUTHORIZED` (`401 Unauthorized`)
- **Kapan muncul:**
  1. Header `Authorization: Bearer <token>` tidak dikirim, skema bukan `Bearer`, format JWT rusak, signature tidak valid, `exp` sudah lewat, atau memakai token bertipe `refresh` pada endpoint Bearer.
  2. `POST /auth/refresh` dengan `refresh_token` yang tidak ditemukan, sudah `revoked_at != NULL`, sudah `expires_at <= now`, atau bertipe `access`.
- **Struktur `details`:** `{}` atau `{"reason": "..."}`.

#### `ACCOUNT_INACTIVE` (`403 Forbidden`)
- **Kapan muncul:**
  1. `POST /auth/login` ketika email & password cocok, tetapi `users.active == false`.
  2. `POST /auth/refresh` atau request Bearer apa pun ketika user pemilik token telah dinonaktifkan (`active == false`).
- **Struktur `details`:** `{}`.

#### `FORBIDDEN` (`403 Forbidden`)
- **Kapan muncul:**
  1. Role pemanggil tidak termasuk dalam `require_roles(...)` endpoint (mis. `CUSTOMER` mengakses `/admin/*`, `/customers`, `/orders/{id}/status`, `/refunds/{id}/approve|reject`; atau `CS`/`ADMIN` mengakses `/me/wallet`, `/me/ledger`, `/wallet/topup`).
  2. `CUSTOMER` mengirim `customer_id` pada `POST /orders`, atau memfilter `?customer_id=<uuid_orang_lain>` pada `GET /orders` / `GET /refunds`.
  3. `CS`/`ADMIN` membuat order (`POST /orders`) untuk `customer_id` yang bukan ber-role `CUSTOMER` atau akunnya `active == false`.
  4. **Segregation of Duties (`BR-23`):** `CS` atau `ADMIN` mencoba menyetujui/menolak refund yang `requested_by == current_user.id` (`details: {"refund_id": "...", "requested_by": "..."}`).
  5. **Anti-Self-Lockout Admin (`ADR-013`):** `ADMIN` mencoba mengubah `role` atau `active=false` pada akunnya sendiri lewat `PATCH /admin/users/{id}`.
- **Struktur `details`:** `{}` atau metadata konteks pelanggaran (`refund_id`, `user_id`, `required_roles`).

#### `NOT_FOUND` (`404 Not Found`)
- **Kapan muncul:**
  1. UUID produk, promo, user, order, invoice, atau refund memang tidak ada di database.
  2. `CUSTOMER`/`CS` memanggil `GET /products/{id}` pada produk dengan `active == false`.
  3. **Anti-IDOR (`BR-07`):** `CUSTOMER` memanggil endpoint by-ID (`/orders/{id}*`, `/refunds/{id}`) milik `CUSTOMER` lain (kecuali bila `BUG_IDOR_ORDER_DETAIL` diaktifkan pada `GET /orders/{id}`).
  4. `GET /orders/{id}/invoice` dipanggil sebelum order pernah mencapai status `PAID` (invoice belum diterbitkan).
  5. Endpoint `/test/*` dipanggil saat `APP_ENV in {"production", "demo"}` atau header `X-Test-Secret` hilang/salah.
  6. Rute HTTP tidak terdaftar di FastAPI.
- **Struktur `details`:** `{}` atau `{"resource": "...", "id": "..."}`.

#### `EMAIL_ALREADY_REGISTERED` (`409 Conflict`)
- **Kapan muncul:** `POST /auth/register` dengan `email` (setelah `strip().lower()`) yang sudah terdaftar di `users.email`.
- **Struktur `details`:** `{"email": "user@example.com"}`.

---

### 2.3 Katalog Produk & Mesin Promo

#### `SKU_ALREADY_EXISTS` (`409 Conflict`)
- **Kapan muncul:** `POST /admin/products` atau `PUT /admin/products/{id}` memakai `sku` yang sudah dipakai produk lain.
- **Struktur `details`:** `{"sku": "..."}`.

#### `PRODUCT_INACTIVE` (`409 Conflict`)
- **Kapan muncul:** `POST /orders` menyertakan `product_id` yang ditemukan di tabel `products`, tetapi `active == false`. (Bila `product_id` sama sekali tidak ada di DB, dikembalikan `404 NOT_FOUND`).
- **Struktur `details`:** `{"product_id": "..."}`.

#### `PROMO_CODE_ALREADY_EXISTS` (`409 Conflict`)
- **Kapan muncul:** `POST /admin/promos` atau `PUT /admin/promos/{id}` memakai `code` (uppercase) yang sudah terdaftar pada promo lain.
- **Struktur `details`:** `{"code": "..."}`.

#### `PROMO_NOT_APPLICABLE` (`409 Conflict`)
- **Kapan muncul:** Saat `POST /orders/{id}/apply-promo` atau re-validasi `POST /orders/{id}/submit`:
  1. `promos.active == false`.
  2. `clock.now() < promos.valid_from` (periode promo belum dimulai).
  3. `order.subtotal < promos.min_subtotal` (kecuali bila `BUG_PROMO_MIN_SUBTOTAL_BYPASS` aktif).
- **Struktur `details`:** `{"code": "...", "reason": "inactive" | "not_started" | "min_subtotal", "subtotal": ..., "min_subtotal": ...}`.

#### `PROMO_EXPIRED` (`409 Conflict`)
- **Kapan muncul:** Saat `apply-promo` atau `submit` ketika `clock.now() > promos.valid_until` (perhatikan batas inklusif: `now == valid_until` **masih valid**).
- **Struktur `details`:** `{"code": "...", "valid_until": "..."}`.

#### `PROMO_QUOTA_EXCEEDED` (`409 Conflict`)
- **Kapan muncul:** Saat `apply-promo`, `submit`, atau penguncian final `FOR UPDATE` pada saat pembayaran menjadi `PAID`, ketika `promos.max_uses IS NOT NULL` dan `promos.used_count >= promos.max_uses`.
- **Struktur `details`:** `{"code": "...", "used_count": ..., "max_uses": ...}`.

---

### 2.4 Wallet, Order, Pembayaran & Idempotensi

#### `TOPUP_LIMIT_EXCEEDED` (`422 Unprocessable Entity`)
- **Kapan muncul:** `POST /wallet/topup` ketika:
  1. `amount < 10_000` atau `amount > 10_000_000` per transaksi (`BR-04`).
  2. Akumulasi top-up user pada hari kalender UTC berjalan (`clock.now()`) ditambah `amount` melebihi `20_000_000` (`Rp 20.000.000`).
- **Struktur `details`:** `{"amount": ..., "min_per_tx": 10000, "max_per_tx": 10000000}` atau `{"amount": ..., "daily_total": ..., "daily_limit": 20000000}`.

#### `INSUFFICIENT_BALANCE` (`409 Conflict`)
- **Kapan muncul:** Pembayaran `WALLET` (`POST /orders/{id}/pay` dalam mode `SUCCESS` atau finalisasi `POST /payments/callback` berstatus `PAID`) ketika `wallets.balance < order.total` setelah baris wallet dikunci (`SELECT ... FOR UPDATE`).
- **Struktur `details`:** `{"balance": ..., "required": ...}`.

#### `ORDER_EXPIRED` (`409 Conflict`)
- **Kapan muncul:** `POST /orders/{id}/pay` dipanggil pada order yang masih berstatus `PENDING_PAYMENT`, tetapi `order.expires_at <= clock.now()` (belum disapu oleh job `run-expiry`).
- **Struktur `details`:** `{"order_id": "...", "expires_at": "..."}`.
- *(Catatan pembeda: Bila order **sudah** diubah statusnya menjadi `EXPIRED` oleh `POST /test/run-expiry`, maka pemanggilan `/pay` ditolak oleh state machine dengan `409 INVALID_STATE_TRANSITION`, `current_status: "EXPIRED"`).*

#### `INVALID_STATE_TRANSITION` (`409 Conflict`)
- **Kapan muncul:**
  1. Setiap upaya transisi `OrderStatus` yang tidak ada di `ORDER_TRANSITIONS` (`STATE_TRANSITIONS.md` Bagian 1.3).
  2. Memasang atau menghapus promo pada order yang bukan `DRAFT`.
  3. Mengajukan refund pada order dengan `total == 0` (`details: {"reason": "zero_total_order"}`).
  4. Mengirim callback webhook dengan status terminal yang bertentangan dengan status terminal `payment_attempts` yang sudah tercatat (mis. `FAILED -> PAID`).
  5. Menyetujui atau menolak refund yang sudah tidak lagi berstatus `REQUESTED` (`APPROVED` atau `REJECTED`).
- **Struktur `details`:** `{"order_id" | "refund_id" | "attempt_id": "...", "current_status": "...", "target_status": "..."}`.

#### `IDEMPOTENCY_CONFLICT` (`409 Conflict`)
- **Kapan muncul:**
  1. `POST /wallet/topup` dikirim ulang dengan `Idempotency-Key` yang sama oleh user yang sama, tetapi `amount` berbeda dari transaksi aslinya.
  2. `POST /orders` dikirim ulang dengan `Idempotency-Key` yang sama untuk `customer_id` yang sama, tetapi daftar `items` (produk/kuantitas) berbeda dari order aslinya.
  3. `POST /orders/{id}/pay` dikirim ulang dengan `Idempotency-Key` yang sudah dipakai pada `order_id` yang berbeda atau dengan `method` pembayaran yang berbeda (selama `BUG_MISSING_IDEMPOTENCY_CHECK` mati).
- **Struktur `details`:** `{"idempotency_key": "..."}`.

#### `WEBHOOK_SIGNATURE_INVALID` (`401 Unauthorized`)
- **Kapan muncul:** `POST /payments/callback` tidak menyertakan header `X-Webhook-Signature` atau nilai hex HMAC-SHA256 atas raw request body dengan kunci `PAYMENT_WEBHOOK_SECRET` tidak cocok (selama `BUG_WEBHOOK_UNSIGNED_ACCEPT` mati).
- **Struktur `details`:** `{}`.

---

### 2.5 Refund

#### `REFUND_WINDOW_EXPIRED` (`409 Conflict`)
- **Kapan muncul:** `POST /orders/{id}/refund` dipanggil ketika `clock.now() - order.paid_at > timedelta(days=7)` (selama `BUG_REFUND_WINDOW_OFF_BY_ONE` mati; saat bug aktif, kondisi berubah menjadi `>= 7 hari`).
- **Struktur `details`:** `{"order_id": "...", "paid_at": "...", "now": "..."}`.

#### `REFUND_ALREADY_EXISTS` (`409 Conflict`)
- **Kapan muncul:** `POST /orders/{id}/refund` dipanggil pada order yang sudah pernah memiliki baris di tabel `refunds` (dijaga oleh pengecekan service + constraint DB `uq_refunds_order_id`).
- **Struktur `details`:** `{"order_id": "...", "refund_id": "..."}`.

#### `REFUND_LIMIT_EXCEEDED` (`403 Forbidden`)
- **Kapan muncul:** User ber-role `CS` memanggil `POST /refunds/{id}/approve` pada refund dengan `amount > 500_000` (`Rp 500.000`, `BR-19`), selama `BUG_CS_REFUND_LIMIT_BYPASS` mati. (`ADMIN` tidak terkena batas ini; `POST /refunds/{id}/reject` oleh `CS` juga tidak terkena batas ini).
- **Struktur `details`:** `{"amount": ..., "cs_max_limit": 500000}`.

---

### 2.6 Kode Error Cadangan Tahap C (Belum Dipicu di Tahap A)

| `code` | HTTP Status | Konteks Rencana Tahap C (`SPEC.md` `BR-17`) |
|---|---:|---|
| `PAYMENT_METHOD_DISABLED` | `409` | Saat pelanggan memilih metode pembayaran di `payment_method_config` yang sedang `enabled = false` atau berada dalam jendela maintenance terjadwal. |
| `PAYMENT_AMOUNT_OUT_OF_RANGE` | `422` | Saat nominal tagihan metode pembayaran berada di luar rentang `[min_amount, max_amount]` dari konfigurasi metode tersebut di `payment_method_config`. |
