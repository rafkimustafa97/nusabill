# Deterministic Testability Hooks Reference (`docs/TEST_HOOKS.md`)

Dokumen ini adalah panduan acuan lengkap pemakaian seluruh endpoint `/test/*` NusaBill (Fase 10 & Fase 11 / `ADR-008`, `ADR-011`, `ADR-015`, `ADR-016`) untuk menyusun otomasi pengujian API, E2E Playwright TypeScript, *mutation-proof* bug injection, dan *load test* k6 secara deterministik tanpa `sleep()`.

---

## 1. Aturan Keamanan Global `/test/*`

Seluruh endpoint di bawah prefix `/test` dilindungi oleh dependency `require_test_access` (`app/core/deps.py`):
1. **`APP_ENV` tidak boleh `"production"`** (*case-insensitive*).
2. **Header `X-Test-Secret` wajib dikirim** dan cocok secara *constant-time* (`secrets.compare_digest`) dengan environment variable `TEST_SECRET` (default lokal di `.env.example`: `change-me-local-test-secret`).
3. **Jika salah satu syarat gagal**, server selalu mengembalikan **`404 NOT_FOUND`** (`{"code": "NOT_FOUND", "message": "Not found.", "details": {}}`), **bukan** `401` atau `403`, agar permukaan endpoint `/test/*` tersembunyi di lingkungan produksi.

---

## 2. Ringkasan Endpoint `/test/*`

| Method & Path | Fungsi Utama | Request Body | Response Sukses (`200 OK`) |
| --- | --- | --- | --- |
| `POST /test/reset` | Mereset jam virtual (`0`), mode gateway (`success`), & runtime bug overrides (kembali ke base env), mengosongkan ke-14 tabel DB (`TRUNCATE`), lalu men-seed 3 user + 30 produk + 5 promo dasar. | *(Kosong)* | `{message, clock_offset_seconds, payment_mode, users, seeded_products, seeded_promos, evaluated_at}` |
| `POST /test/seed` | Membuat data skenario spesifik (`users` + saldo awal, `promos`, `orders` di status mana pun) secara atomik tanpa merusak invariant ledger. | `{users?: [...], promos?: [...], orders?: [...]}` | `{users: [...], promos: [...], orders: [...]}` *(lengkap dengan UUID, nomor invoice, & `refund_id`)* |
| `POST /test/clock` | Mengatur offset absolut (`offset_seconds`) **atau** menggeser jam relatif (`advance_seconds`) dalam satuan detik. | `{"offset_seconds": int}` **ATAU** `{"advance_seconds": int}` | `{offset_seconds, current_utc}` |
| `POST /test/run-expiry` | Menjalankan job kedaluwarsa otomatis (`PENDING_PAYMENT -> EXPIRED` untuk `expires_at <= clock.now()`, `BR-04`). | *(Kosong)* | `{expired_count, expired_order_ids, evaluated_at}` |
| `POST /test/payment-mode` | Mengatur mode simulasi Fake Payment Gateway (`ADR-011`). | `{"mode": "success" \| "fail" \| "timeout" \| "delayed-callback"}` | `{mode}` |
| `GET /test/invariants` | Memeriksa seluruh wallet terhadap invariant `balance >= 0` (`BR-01`) dan `balance == SUM(wallet_ledger.amount)` (`BR-09`). | — | `{ok: bool, checked_wallets: int, violations: [...]}` |
| `GET /test/bugs` | Membaca status efektif, nilai dasar env, dan override runtime dari ke-8 flag `BUG_*` (Fase 11). | — | `{flags, active_flags, env_defaults, runtime_overrides}` |
| `POST /test/bugs` | Mengaktifkan/menonaktifkan override runtime `BUG_*` atau mereset override kembali ke nilai dasar env (`ADR-016`). | `{"flags"?: {"BUG_*": bool}, "reset"?: bool}` | `{flags, active_flags, env_defaults, runtime_overrides}` |

---

## 3. Detail Kontrak, Payload, & Contoh Pemakaian per Endpoint

### A. `POST /test/reset` — Reset Bersih & Seed Dasar

Mengembalikan database dan state runtime aplikasi ke titik nol deterministik. Aman dipanggil di `beforeAll` / `beforeEach` suite otomasi.

#### Data Dasar yang Selalu Tersedia Setelah `/test/reset`:
1. **3 Akun Dasar (Password seragam: `Password123`):**
   - **Admin:** `admin@nusabill.test` (`role: ADMIN`, `status: ACTIVE`)
   - **CS:** `cs@nusabill.test` (`role: CS`, `status: ACTIVE`)
   - **Customer:** `customer@nusabill.test` (`role: CUSTOMER`, `status: ACTIVE`, `wallet.balance = 0`, `0` baris `wallet_ledger`)
2. **30 Produk Katalog Aktif:** `10 DATA`, `10 PULSA`, `10 VOUCHER` (contoh SKU: `DATA-HARIAN-1GB` Rp8.000, `PULSA-REG-50K` Rp50.000, `PULSA-REG-100K` Rp100.000, `VOUCHER-BELANJA-500K` Rp500.000; daftar lengkap di [`docs/CATALOG_RULES.md`](./CATALOG_RULES.md)).
3. **5 Kode Promo dengan Kondisi Berbeda:**
   - `HEMAT10`: **Aktif `PERCENT`** (`1000 bps` = 10%, `max_discount` Rp25.000, `min_spend` Rp20.000, `quota=100, used=0`).
   - `POTONG15RB`: **Aktif `FIXED`** (potongan Rp15.000, `min_spend` Rp50.000, `quota=50, used=0`).
   - `EXPIRED20`: **Kedaluwarsa** (`valid_to` = H-1 -> memicu `422 PROMO_EXPIRED`).
   - `HABIS50`: **Kuota Habis** (`quota=10, used=10` -> memicu `422 PROMO_QUOTA_EXHAUSTED`).
   - `SULTAN25`: **Minimum Belanja Tinggi** (`2500 bps` = 25%, `min_spend` Rp300.000 -> memicu `422 PROMO_MIN_SPEND` pada belanja kecil).

#### Contoh Pemakaian (`curl`):
```bash
curl -X POST http://localhost:8000/test/reset \
  -H "X-Test-Secret: change-me-local-test-secret"
```

#### Contoh Response (`200 OK`):
```json
{
  "message": "Database reset and baseline seed completed.",
  "clock_offset_seconds": 0,
  "payment_mode": "success",
  "users": {
    "admin_id": "3c4a2b19-...",
    "admin_email": "admin@nusabill.test",
    "cs_id": "8e1f0d42-...",
    "cs_email": "cs@nusabill.test",
    "customer_id": "a791c503-...",
    "customer_email": "customer@nusabill.test",
    "default_password": "Password123"
  },
  "seeded_products": 30,
  "seeded_promos": 5,
  "evaluated_at": "2026-12-15T01:30:00Z"
}
```

---

### B. `POST /test/seed` — Buat Data Spesifik (*Invariant-Preserving*)

Membuat kombinasi `users`, `promos`, dan `orders` dalam satu transaksi atomik. Anda dapat memberi alias lokal `"key"` pada user/promo agar langsung direferensikan oleh `orders` dalam request yang sama tanpa perlu `POST` bertahap.

#### Struktur Field Payload (`TestSeedRequest`):
- **`users`** *(opsional, list)*:
  - `key?: str` — alias lokal untuk direferensikan oleh `orders[].customer_key`.
  - `email?: str` — otomatis digenerate unik `seed.<hex>@nusabill.test` bila dikosongkan.
  - `password?: str` — default `"Password123"` (wajib >= 8 karakter huruf + angka).
  - `full_name?: str` — default `"Seeded User"`.
  - `role?: "CUSTOMER" | "CS" | "ADMIN"` — default `"CUSTOMER"`.
  - `status?: "ACTIVE" | "SUSPENDED"` — default `"ACTIVE"`.
  - `initial_balance?: int` — default `0` (khusus `CUSTOMER`; otomatis membuat baris `PaymentAttempt(TOPUP, PAID)` + `WalletLedger(TOPUP)`).
- **`promos`** *(opsional, list)*:
  - `key?: str` — alias lokal untuk `orders[].promo_key`.
  - `code: str` — kode unik uppercase (`2..64` karakter `[A-Z0-9_-]`).
  - `discount_type: "PERCENT" | "FIXED"` — `PERCENT` dalam `bps` (`1..10000`), `FIXED` dalam Rupiah (`> 0`).
  - `value: int`, `max_discount?: int | null`, `min_spend?: int` (`0`), `quota?: int` (`100`), `used?: int` (`0`), `valid_from?: ISO8601`, `valid_to?: ISO8601`, `active?: bool` (`true`).
- **`orders`** *(opsional, list)*:
  - Target pembeli (**tepat salah satu**): `customer_key` | `customer_email` | `customer_id`.
  - `items`: minimal 1 item `{sku: "PULSA-REG-100K", qty: 1}` **atau** `{product_id: "<uuid>", qty: 1}`.
  - `status`: mendukung **seluruh 10 status** (`DRAFT`, `PENDING_PAYMENT`, `PAID`, `PROCESSING`, `COMPLETED`, `CANCELLED`, `EXPIRED`, `REFUND_REQUESTED`, `REFUNDED`, `REFUND_REJECTED`).
  - Promo opsional (**paling banyak satu**): `promo_key` | `promo_code` | `promo_id`.
  - `paid_age_seconds?: int` (`default: 0`) — memundurkan `paid_at` sejauh `N` detik ke masa lalu (contoh: `691200` = 8 hari lalu untuk langsung menguji penolakan `422 REFUND_WINDOW_EXPIRED`).
  - `refund_reason?: str`, `decision_reason?: str | null` (dipakai bila `status` adalah `REFUND_*`).

> **Jaminan Invariant pada `POST /test/seed`:**
> - Order `PAID` dan seluruh status pasca-bayar otomatis memiliki `Invoice` urut (`NB-YYYYMM-XXXXXX`), `PaymentAttempt(PAID)`, dan pasangan pendanaan + debit `WalletLedger` sehingga saldo bersih user tetap sesuai `initial_balance` (atau `initial_balance + order.total` bila statusnya `REFUNDED`), dan `GET /test/invariants` dijamin tetap `ok: true`.

#### Contoh Pemakaian: Menyiapkan Skenario Uji `Approve Refund > Rp500.000` dalam 1 Request
```bash
curl -X POST http://localhost:8000/test/seed \
  -H "X-Test-Secret: change-me-local-test-secret" \
  -H "Content-Type: application/json" \
  -d '{
    "users": [
      {
        "key": "sultan",
        "email": "sultan@nusabill.test",
        "full_name": "Sultan Pelanggan",
        "role": "CUSTOMER",
        "initial_balance": 200000
      }
    ],
    "orders": [
      {
        "customer_key": "sultan",
        "items": [{"sku": "VOUCHER-BELANJA-500K", "qty": 2}],
        "status": "REFUND_REQUESTED",
        "refund_reason": "Salah beli nominal besar Rp1.000.000"
      }
    ]
  }'
```

#### Contoh Response (`200 OK`):
```json
{
  "users": [
    {
      "key": "sultan",
      "id": "d21a8e11-...",
      "email": "sultan@nusabill.test",
      "role": "CUSTOMER",
      "status": "ACTIVE",
      "wallet_id": "910b4c77-...",
      "wallet_balance": 200000
    }
  ],
  "promos": [],
  "orders": [
    {
      "id": "5f09e312-...",
      "user_id": "d21a8e11-...",
      "status": "REFUND_REQUESTED",
      "subtotal": 1000000,
      "discount": 0,
      "total": 1000000,
      "invoice_id": "19ca4480-...",
      "invoice_number": "NB-202612-000001",
      "refund_id": "7b83d104-..."
    }
  ]
}
```
*(Test Anda tinggal langsung memanggil `POST /refunds/7b83d104-.../approve` memakai token `CS` -> verifikasi `403 REFUND_LIMIT_EXCEEDED`, lalu memakai token `ADMIN` -> verifikasi `200 OK`!).*

---

### C. `POST /test/clock` — Geser atau Atur Waktu Virtual

Mengendalikan `app/core/clock.py` tanpa `sleep()`. Kirim **tepat salah satu** field berikut (`422 VALIDATION_ERROR` jika keduanya dikirim bersamaan atau kosong):

1. **Geser relatif kumulatif (`advance_seconds`):** Menambah/mengurangi offset dari posisi jam virtual saat ini.
   ```bash
   # Majukan waktu 15 menit + 1 detik (901 detik)
   curl -X POST http://localhost:8000/test/clock \
     -H "X-Test-Secret: change-me-local-test-secret" \
     -H "Content-Type: application/json" \
     -d '{"advance_seconds": 901}'
   ```
2. **Atur offset absolut (`offset_seconds`):** Menetapkan offset pasti dari jam UTC sistem (`0` untuk kembali ke waktu nyata).
   ```bash
   # Kembalikan jam aplikasi ke waktu UTC normal
   curl -X POST http://localhost:8000/test/clock \
     -H "X-Test-Secret: change-me-local-test-secret" \
     -H "Content-Type: application/json" \
     -d '{"offset_seconds": 0}'
   ```

> **Catatan Penting Interaksi `POST /test/clock` dengan Token JWT (`ADR-006`):**
> Masa berlaku JWT Access Token adalah **15 menit (`900` detik)** dan dievaluasi terhadap `clock.now()`.
> - Jika Anda login pada `t = 0`, lalu memanggil `POST /test/clock {"advance_seconds": 901}` (atau `+7 hari`), maka **access token lama Anda ikut kedaluwarsa (`401 UNAUTHORIZED`)** — silakan panggil `POST /auth/refresh` atau `POST /auth/login` ulang setelah memajukan jam `>= 900` detik!
> - Begitu pula jika Anda memundurkan jam ke belakang melewati waktu `iat` token, token tersebut akan ditolak sebagai *"issued-at claim is in the future"*.

---

### D. `POST /test/run-expiry` — Eksekusi Job Kedaluwarsa Order

Memicu transisi `PENDING_PAYMENT -> EXPIRED` (`BR-04`) untuk seluruh order yang memiliki `expires_at <= clock.now()`.

```bash
# Pola standar uji BR-04 tanpa menunggu 15 menit nyata:
# 1) Buat order PENDING_PAYMENT
# 2) POST /test/clock {"advance_seconds": 901}
# 3) Jalankan job expiry:
curl -X POST http://localhost:8000/test/run-expiry \
  -H "X-Test-Secret: change-me-local-test-secret"
```

Response (`200 OK`):
```json
{
  "expired_count": 1,
  "expired_order_ids": ["44e8a920-..."],
  "evaluated_at": "2026-12-15T01:45:01Z"
}
```

---

### E. `POST /test/payment-mode` — Simulasi Fake Payment Gateway

Mengatur perilaku `POST /orders/{id}/pay` secara deterministik (`ADR-011`):
- `"success"` *(default)*: Pembayaran langsung `PAID`, saldo terdebit, invoice terbit.
- `"fail"`: Attempt tercatat `FAILED`, saldo & kuota promo utuh, order tetap `PENDING_PAYMENT`.
- `"timeout"`: Attempt tercatat `FAILED` (`gateway_mode: "timeout", retriable: true`), order tetap `PENDING_PAYMENT` dan aman dicoba ulang dengan `Idempotency-Key` baru.
- `"delayed-callback"`: Attempt berstatus `PENDING` menunggu webhook HMAC `POST /payments/callback`.

```bash
curl -X POST http://localhost:8000/test/payment-mode \
  -H "X-Test-Secret: change-me-local-test-secret" \
  -H "Content-Type: application/json" \
  -d '{"mode": "timeout"}'
```

---

### F. `GET /test/invariants` — Pemeriksaan Invariant Finansial Global

Memverifikasi seluruh baris `wallets` di PostgreSQL terhadap dua hukum emas NusaBill (`BR-01`: `balance >= 0`, dan `BR-09`: `balance == COALESCE(SUM(wallet_ledger.amount), 0)`). Sangat disarankan dipanggil pada hook `afterEach` / `afterAll` test suite Anda.

```bash
curl http://localhost:8000/test/invariants \
  -H "X-Test-Secret: change-me-local-test-secret"
```

Response sehat (`200 OK`):
```json
{
  "ok": true,
  "checked_wallets": 2,
  "violations": []
}
```

---

### G. `GET /test/bugs` & `POST /test/bugs` — Kontrol Feature Flag Bug Injection (Fase 11)

Mengelola *runtime override* untuk ke-8 feature flag bug inti (`BUG_DOUBLE_CHARGE`, `BUG_NEGATIVE_BALANCE`, `BUG_PROMO_EXPIRED_OK`, `BUG_IDOR_ORDER`, `BUG_CS_REFUND_LIMIT`, `BUG_WRONG_ROUNDING`, `BUG_SLOW_CATALOG`, `BUG_STATE_SKIP`). Detail perilaku tiap bug terdapat di [`docs/BUG_INJECTION.md`](./BUG_INJECTION.md).

- Mengirim nama flag di luar daftar resmi atau nilai non-boolean (`"true"` string) ditolak dengan `422 VALIDATION_ERROR`.
- `POST /test/reset` menghapus seluruh `runtime_overrides` dan mengembalikan state efektif ke `env_defaults` container.

```bash
# Aktifkan BUG_IDOR_ORDER secara runtime
curl -X POST http://localhost:8000/test/bugs \
  -H "X-Test-Secret: change-me-local-test-secret" \
  -H "Content-Type: application/json" \
  -d '{"flags": {"BUG_IDOR_ORDER": true}}'

# Hapus seluruh runtime override (kembali ke env_defaults)
curl -X POST http://localhost:8000/test/bugs \
  -H "X-Test-Secret: change-me-local-test-secret" \
  -H "Content-Type: application/json" \
  -d '{"reset": true}'
```

Response (`200 OK`):
```json
{
  "flags": {
    "BUG_DOUBLE_CHARGE": false,
    "BUG_NEGATIVE_BALANCE": false,
    "BUG_PROMO_EXPIRED_OK": false,
    "BUG_IDOR_ORDER": true,
    "BUG_CS_REFUND_LIMIT": false,
    "BUG_WRONG_ROUNDING": false,
    "BUG_SLOW_CATALOG": false,
    "BUG_STATE_SKIP": false
  },
  "active_flags": ["BUG_IDOR_ORDER"],
  "env_defaults": {
    "BUG_DOUBLE_CHARGE": false,
    "BUG_NEGATIVE_BALANCE": false,
    "BUG_PROMO_EXPIRED_OK": false,
    "BUG_IDOR_ORDER": false,
    "BUG_CS_REFUND_LIMIT": false,
    "BUG_WRONG_ROUNDING": false,
    "BUG_SLOW_CATALOG": false,
    "BUG_STATE_SKIP": false
  },
  "runtime_overrides": {
    "BUG_IDOR_ORDER": true
  }
}
```
