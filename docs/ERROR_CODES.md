# Katalog Kode Error (`docs/ERROR_CODES.md`)

Seluruh respons error dari backend FastAPI NusaBill dibungkus secara konsisten oleh exception handler global di `backend/app/core/errors.py` dalam format JSON seragam sesuai [`docs/SPEC.md`](./SPEC.md) Bagian 7, dan selalu menyertakan header `X-Request-Id`:

```json
{
  "code": "KODE_ERROR_HURUF_BESAR",
  "message": "Pesan penjelasan singkat yang dapat dibaca manusia.",
  "details": {}
}
```

---

## 1. Ringkasan Seluruh `23` Kode Error Resmi (`docs/SPEC.md` Bagian 7)

Seluruh `23` kode error di bawah ini berasal langsung dari `docs/SPEC.md` Bagian 7 (`21` kode aktif dipicu di runtime Tahap A, dan `2` kode disiapkan untuk metode asinkron multi-channel di Tahap C: `PAYMENT_METHOD_INACTIVE` serta `PAYMENT_ATTEMPT_NOT_PENDING`).

| # | `code` | HTTP Status | Status Tahap A | Kategori / Aturan Terkait |
|---:|---|---:|---|---|
| 1 | `VALIDATION_ERROR` | `422` | **Aktif** | Validasi skema Pydantic, parameter query/header, atau prasyarat input |
| 2 | `AUTH_INVALID_CREDENTIALS` | `401` | **Aktif** | Email/password login salah atau `current_password` salah |
| 3 | `AUTH_LOCKED` | `423` | **Aktif** | Akun terkunci `15 menit` setelah `5x` login gagal berturut-turut (`BR-08`) |
| 4 | `UNAUTHORIZED` | `401` | **Aktif** | Bearer JWT hilang/rusak/expired atau refresh token tidak valid/revoked/replayed |
| 5 | `FORBIDDEN` | `403` | **Aktif** | Pelanggaran RBAC role, akun `SUSPENDED`, filter koleksi orang lain, SoD `BR-23`, anti-self-lockout Admin |
| 6 | `NOT_FOUND` | `404` | **Aktif** | UUID tidak ada, produk `active=false` bagi non-Admin, anti-IDOR `BR-07`, invoice belum terbit, guard `/test/*` |
| 7 | `METHOD_NOT_ALLOWED` | `405` | **Aktif** | HTTP verb tidak didukung pada path yang terdaftar |
| 8 | `CONFLICT` | `409` | **Aktif** | Duplikasi data unik (`email` registrasi, `sku` produk, `code` promo) |
| 9 | `INSUFFICIENT_BALANCE` | `409` | **Aktif** | Saldo `wallets.balance < orders.total` saat pembayaran (`BR-01`) |
| 10 | `PROMO_EXPIRED` | `422` | **Aktif** | `clock.now() < valid_from` atau `clock.now() > valid_to` (`BR-03`) |
| 11 | `PROMO_QUOTA_EXHAUSTED` | `422` | **Aktif** | `promos.used >= promos.quota` saat pasang promo atau pelunasan (`BR-03`) |
| 12 | `PROMO_MIN_SPEND` | `422` | **Aktif** | `orders.subtotal < promos.min_spend` (`BR-03`) |
| 13 | `INVALID_STATE_TRANSITION` | `409` | **Aktif** | Pelanggaran tabel transisi `OrderStatus` (`SPEC.md` §3) atau `RefundStatus` |
| 14 | `IDEMPOTENCY_CONFLICT` | `409` | **Aktif** | `Idempotency-Key` sama dipakai ulang dengan payload/`order_id` berbeda (`BR-02`) |
| 15 | `REFUND_WINDOW_EXPIRED` | `422` | **Aktif** | Pengajuan refund saat `clock.now() - paid_at > 7 hari` (`BR-05`) |
| 16 | `REFUND_ALREADY_EXISTS` | `409` | **Aktif** | Pengajuan refund duplikat saat order sedang `REFUND_REQUESTED` (`BR-05`) |
| 17 | `REFUND_LIMIT_EXCEEDED` | `403` | **Aktif** | `CS` mencoba meng-`approve` refund dengan `amount > Rp500.000` (`BR-06`) |
| 18 | `PAYMENT_AMOUNT_OUT_OF_RANGE` | `422` | **Aktif** | Top-up `< Rp10.000`, `> Rp10.000.000`/transaksi, atau akumulasi `> Rp20.000.000`/hari UTC (`BR-18`, & batas channel `BR-17` di Tahap C) |
| 19 | `WEBHOOK_SIGNATURE_INVALID` | `401` | **Aktif** | Header `X-Webhook-Signature` hilang atau HMAC-SHA256 tidak cocok (`BR-13`) |
| 20 | `SERVICE_UNAVAILABLE` | `503` | **Aktif** | Database PostgreSQL gagal merespons pada `GET /health` |
| 21 | `INTERNAL_ERROR` | `500` | **Aktif** | Fallback exception tak terduga (tanpa membocorkan stack trace internal, `ADR-014`) |
| 22 | `PAYMENT_METHOD_INACTIVE` | `422` | *Cadangan Tahap C* | Saat memilih metode/channel di `payment_method_config` dengan `active = false` (`BR-17`) |
| 23 | `PAYMENT_ATTEMPT_NOT_PENDING` | `409` | *Cadangan Tahap C* | Saat simulator eksternal mencoba mengeksekusi aksi pada attempt yang bukan `PENDING` |

---

## 2. Spesifikasi Kondisi Pemicu & Struktur `details`

### 2.1 Validasi, HTTP Standar, & Infrastruktur

- **`VALIDATION_ERROR` (`422`):**
  - Pemicu: (a) kegagalan skema Pydantic v2 / FastAPI (`details: {"errors": [{"loc": [...], "msg": "...", "type": "..."}]}`); (b) header wajib `Idempotency-Key` tidak dikirim/kosong pada `POST /orders/{id}/pay`; (c) `CS`/`ADMIN` tidak mengisi `customer_id` pada `POST /orders`; (d) filter `min_price > max_price` atau `date_from > date_to`; (e) `PUT /admin/promos/{id}` dengan `quota < used`, `PERCENT value > 10000` bps, atau `FIXED` diberi `max_discount`; (f) mengajukan refund pada order gratis `orders.total == 0`; (g) `POST /test/clock` mengisi kedua `offset_seconds` dan `advance_seconds` sekaligus atau kosong.
- **`METHOD_NOT_ALLOWED` (`405`):** Memanggil HTTP method yang tidak didukung pada path yang ada (mis. `DELETE /me`).
- **`CONFLICT` (`409`):** Pelanggaran keunikan entitas master: registrasi email yang sudah terdaftar (`POST /auth/register`, case-insensitive), duplikasi `sku` produk (`POST/PUT /admin/products`), atau duplikasi `code` promo (`POST/PUT /admin/promos`, case-insensitive).
- **`SERVICE_UNAVAILABLE` (`503`):** `GET /health` ketika `SELECT 1` ke PostgreSQL gagal.
- **`INTERNAL_ERROR` (`500`):** Penanganan fallback exception tak terduga dengan header `X-Request-Id` tetap terlampir.

### 2.2 Autentikasi, Lockout Brute-Force, & Otorisasi

- **`AUTH_INVALID_CREDENTIALS` (`401`):**
  - `POST /auth/login` ketika email tidak ditemukan (setelah menjalankan `verify_dummy_password()` *constant-time* `IMP-02`) atau password salah pada percobaan gagal ke-1 s/d ke-4.
  - `POST /auth/change-password` ketika `current_password` salah.
- **`AUTH_LOCKED` (`423`):**
  - `POST /auth/login` pada kegagalan ke-5 berturut-turut (`locked_until = clock.now() + 15 menit`, `BR-08`), serta setiap percobaan login berikutnya (meskipun password benar!) selama `clock.now() < locked_until`. `details` memuat `{"locked_until": "<ISO8601>"}`.
- **`UNAUTHORIZED` (`401`):**
  - Header `Authorization: Bearer <token>` hilang, format salah, signature tidak valid, `exp <= clock.now()`, `iat > clock.now()`, atau token bertipe `refresh` dipakai sebagai access token.
  - `POST /auth/refresh` dengan token tidak dikenal, kedaluwarsa, sudah dicabut (`revoked_at != null`), atau terdeteksi *token replay* (`replaced_by_id != null` yang sekaligus mencabut semua sesi aktif user tersebut, `IMP-03`).
- **`FORBIDDEN` (`403`):**
  - Role pemanggil tidak termasuk role yang diizinkan pada endpoint (`SPEC.md` §2).
  - Akun pemanggil berstatus `status = "SUSPENDED"` (pada `/auth/login`, `/auth/refresh`, maupun seluruh endpoint terproteksi).
  - `CUSTOMER` menyertakan field `customer_id` pada `POST /orders` (`IMP-07`), atau memfilter `?customer_id=<orang_lain>` pada `GET /orders` / `GET /refunds`.
  - `CS`/`ADMIN` membuat order (`POST /orders`) untuk `customer_id` yang berstatus `SUSPENDED`.
  - **Segregation of Duties (`BR-23`):** `CS` atau `ADMIN` mencoba meng-`approve` atau me-`reject` refund yang diajukan oleh dirinya sendiri (`decided_by == requested_by`).
  - **Anti-Self-Lockout Admin (`ADR-013`, `IMP-05`):** `ADMIN` mencoba menurunkan `role` dirinya sendiri atau mengubah `status` dirinya sendiri menjadi `SUSPENDED` pada `PATCH /admin/users/{id}`.
- **`NOT_FOUND` (`404`):**
  - UUID entitas tidak ditemukan di DB (termasuk `CS`/`ADMIN` membuat order untuk `customer_id` yang bukan akun `CUSTOMER`, atau kode promo tidak ada / `active=false` saat `apply-promo` / `pay`).
  - `CUSTOMER` atau `CS` mengakses `GET /products/{id}` dengan `active = false`.
  - **Anti-IDOR (`BR-07`):** `CUSTOMER` mengakses endpoint satuan (`/orders/{id}*`, `/orders/{id}/invoice`, `/refunds/{id}`) milik customer lain (kecuali pada `GET /orders/{id}` saat `BUG_IDOR_ORDER` dinyalakan).
  - `GET /orders/{id}/invoice` dipanggil pada order yang belum pernah mencapai status `PAID`.
  - Endpoint `/test/*` dipanggil saat `APP_ENV in {"production", "demo"}` atau header `X-Test-Secret` hilang/tidak cocok.

### 2.3 Wallet, Order, Promo, Pembayaran, & Refund

- **`PAYMENT_AMOUNT_OUT_OF_RANGE` (`422`):** `POST /wallet/topup` dengan `amount < 10_000`, `amount > 10_000_000`, atau menyebabkan total top-up `PAID` user pada hari kalender UTC berjalan (`clock.now()`) melampaui `20_000_000` (`SPEC.md` §1 & `BR-18`).
- **`INSUFFICIENT_BALANCE` (`409`):** Saldo `wallets.balance` pemilik order lebih kecil dari `orders.total` saat `POST /orders/{id}/pay` ( atau saat penyelesaian `POST /payments/callback` `PAID`), selama `BUG_NEGATIVE_BALANCE` mati (`BR-01`).
- **`PROMO_EXPIRED` (`422`):** `POST /orders/{id}/apply-promo` atau validasi ulang saat `POST /orders/{id}/pay` ketika `clock.now() < promo.valid_from` atau `clock.now() > promo.valid_to` (dievaluasi urutan pertama setelah cek eksistensi/`active`, selama `BUG_PROMO_EXPIRED_OK` mati; `BR-03`).
- **`PROMO_QUOTA_EXHAUSTED` (`422`):** `promos.used >= promos.quota` saat `apply-promo` atau saat penguncian atomik `FOR UPDATE` pada pelunasan order (`BR-03`, urutan evaluasi kedua setelah `PROMO_EXPIRED`).
- **`PROMO_MIN_SPEND` (`422`):** `orders.subtotal < promos.min_spend` saat `apply-promo` atau pelunasan (`BR-03`, urutan evaluasi ketiga).
- **`INVALID_STATE_TRANSITION` (`409`):**
  - Setiap upaya transisi `OrderStatus` yang tidak terdaftar di `ORDER_TRANSITIONS` (`STATE_TRANSITIONS.md` §1.3), termasuk membayar/membatalkan/mengubah promo pada order `PENDING_PAYMENT` yang sudah mencapai `clock.now() >= expires_at` (`15 menit`, `BR-04`, karena real-time guard menandai order menjadi `EXPIRED` terlebih dahulu), melompat `PAID -> COMPLETED` langsung, atau mengajukan refund pada order `PROCESSING` / `REFUNDED` / `REFUND_REJECTED`.
  - Meng-`approve` atau me-`reject` refund yang tidak lagi berstatus `REQUESTED`.
- **`IDEMPOTENCY_CONFLICT` (`409`):** Mengirim ulang `Idempotency-Key` yang sudah pernah dipakai oleh user yang sama pada `POST /wallet/topup` (nominal berbeda), `POST /orders` (komposisi item/`as_draft`/`customer_id` berbeda), atau `POST /orders/{id}/pay` (`order_id` atau `note` berbeda, selama `BUG_DOUBLE_CHARGE` mati; `BR-02`).
- **`WEBHOOK_SIGNATURE_INVALID` (`401`):** `POST /payments/callback` tanpa header `X-Webhook-Signature` atau signature HMAC-SHA256 tidak cocok dengan `WEBHOOK_SECRET` atas raw body; event tetap di-commit ke `payment_events` dengan `signature_valid = false` (`BR-13`).
- **`REFUND_WINDOW_EXPIRED` (`422`):** `POST /orders/{id}/refund` ketika `clock.now() - order.paid_at > 7 hari` (`604.800` detik; batas `<= 7 hari` bersifat inklusif, `BR-05`).
- **`REFUND_ALREADY_EXISTS` (`409`):** `POST /orders/{id}/refund` dipanggil lagi ketika order sedang berstatus `REFUND_REQUESTED` (`BR-05`).
- **`REFUND_LIMIT_EXCEEDED` (`403`):** User ber-role `CS` memanggil `POST /refunds/{id}/approve` pada refund dengan `amount > 500_000` (`Rp500.000`, selama `BUG_CS_REFUND_LIMIT` mati; `BR-06`).
