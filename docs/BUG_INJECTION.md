# Bug Injection Reference (`docs/BUG_INJECTION.md`)

Dokumen ini mendokumentasikan mekanisme **Bug Injection Inti (Fase 11 / `ADR-016`)** pada NusaBill. Fitur ini menyisipkan 8 cacat perangkat lunak yang dikontrol secara deterministik melalui *feature flag* `BUG_*` sebagai sarana pembuktian ketajaman suite pengujian otomatis QA (*mutation-proof testing*: test wajib **hijau saat seluruh flag `OFF`** dan **merah saat flag terkait `ON`**).

---

## 1. Jaminan Keamanan & Arsitektur Registry Dua Lapis

Seluruh flag dikelola oleh `BugFlagRegistry` di [`backend/app/core/bug_flags.py`](../backend/app/core/bug_flags.py) dengan tiga jaminan utama:

1. **Default `OFF` & Perilaku Normal Utuh:** Seluruh ke-8 flag bernilai default `false`. Saat flag `OFF`, jalur kode aplikasi berjalan identik dengan spesifikasi terkunci [`docs/SPEC.md`](./SPEC.md).
2. **Hard-Off di Production:** Apabila `APP_ENV=production`, `is_bug_enabled(...)` **selalu mengembalikan `False`** meskipun terdapat environment variable `BUG_*=true` yang tidak sengaja terpasang, dan endpoint `/test/bugs` mengembalikan `404 NOT_FOUND`.
3. **Registry Dua Lapis (`Base Env` + `Runtime Override`):**
   - **Lapis 1 (`Base Env`):** Dibaca dari environment variable container (`BUG_DOUBLE_CHARGE=true`, dst.). Cocok untuk job CI `mutation-proof` yang menjalankan seluruh test suite terhadap satu container ber-flag aktif.
   - **Lapis 2 (`Runtime Override`):** Diubah secara instan tanpa restart container melalui `POST /test/bugs` (wajib header `X-Test-Secret`).
   - **Interaksi dengan `POST /test/reset`:** Memanggil `POST /test/reset` menghapus seluruh *runtime override* (`POST /test/bugs`) namun **mempertahankan nilai `Base Env`** container, sehingga `beforeEach -> POST /test/reset` pada Playwright/API test tidak mematikan flag environment pada job CI `mutation-proof`.

---

## 2. Tabel Ke-8 Bug Flag Inti

| Flag | Lokasi File & Titik Injeksi | Perilaku Saat Flag `ON` (vs Normal `OFF`) | Aturan Bisnis & Spesifikasi yang Dilanggar | Target Lapisan Test Penangkap |
| :--- | :--- | :--- | :--- | :--- |
| `BUG_DOUBLE_CHARGE` | [`backend/app/services/payment_service.py`](../backend/app/services/payment_service.py) — `execute_order_wallet_payment` (`# BUG_INJECTION` baris 171) | `POST /orders/{id}/pay` mengabaikan kecocokan/konflik `Idempotency-Key` yang sudah pernah dipakai; retry dengan `Idempotency-Key` sama pada order `PAID` memotong saldo wallet kedua kalinya (`200 OK`, 2 baris `PURCHASE` di `wallet_ledger`). *(Normal: idempotent tanpa potong ulang / `409 IDEMPOTENCY_CONFLICT`)*. | **`BR-02`** & **`ADR-011`** (Idempotency pembayaran) | API idempotency test |
| `BUG_NEGATIVE_BALANCE` | [`backend/app/services/wallet_service.py`](../backend/app/services/wallet_service.py) — `debit_wallet_in_tx` (`# BUG_INJECTION` baris 155) | Membaca `wallets` tanpa penguncian baris `SELECT ... FOR UPDATE`, melewatkan pengecekan `wallet.balance < amount`, membuka *race window* 20ms, mencatat debit penuh di `wallet_ledger`, dan meng-clamp kolom `wallets.balance` (`>= 0`). Mengakibatkan *overdraft* / *double-spend* paralel lolos `200 OK` dengan `SUM(wallet_ledger.amount) < 0` serta merusak `GET /test/invariants`. *(Normal: row lock `FOR UPDATE` + tolak `409 INSUFFICIENT_BALANCE`)*. | **`BR-01`**, **`BR-09`**, & **`ADR-008`** (Anti-saldo negatif, row lock, & invariant ledger = saldo) | API concurrency test, `GET /test/invariants`, k6 |
| `BUG_PROMO_EXPIRED_OK` | [`backend/app/services/promo_service.py`](../backend/app/services/promo_service.py) — `validate_promo_for_order` (`# BUG_INJECTION` baris 115) | Melewatkan validasi rentang tanggal `[valid_from, valid_to]` sehingga kode promo kedaluwarsa (mis. `EXPIRED20`) tetap diterima saat `apply-promo` dan saat pelunasan `pay`. *(Normal: ditolak `422 PROMO_EXPIRED`)*. | **`BR-03`** & **`ADR-010`** (Penolakan promo di luar masa berlaku) | API & E2E promo validation test |
| `BUG_IDOR_ORDER` | [`backend/app/services/order_service.py`](../backend/app/services/order_service.py) — `get_order_detail` (`# BUG_INJECTION` baris 293) | `GET /orders/{id}` hanya memeriksa apakah UUID order ada di DB tanpa memeriksa kepemilikan `order.user_id == current_user.id`, sehingga `CUSTOMER` dapat membaca detail order milik customer lain (`200 OK`). *(Normal: isolasi `404 NOT_FOUND`)*. | **`BR-07`**, **`SPEC.md` Bagian 2**, & **`ADR-009`** (Isolasi resource antar customer) | API authorization matrix test, E2E UI access test |
| `BUG_CS_REFUND_LIMIT` | [`backend/app/services/refund_service.py`](../backend/app/services/refund_service.py) — `_enforce_cs_refund_approval_limit` (`# BUG_INJECTION` baris 94) | Mengabaikan batas maksimal wewenang `CS` sebesar `Rp500.000` pada `POST /refunds/{id}/approve`, sehingga `CS` berhasil menyetujui refund `> Rp500.000` (`200 OK`). *(Normal: ditolak `403 REFUND_LIMIT_EXCEEDED`)*. | **`BR-06`**, **`SPEC.md` Bagian 1–2**, & **`ADR-012`** (Batas nominal approve refund CS) | API + E2E refund boundary/RBAC test |
| `BUG_WRONG_ROUNDING` | [`backend/app/services/promo_service.py`](../backend/app/services/promo_service.py) — `calculate_promo_discount` (`# BUG_INJECTION` baris 76) | Menghitung diskon `PERCENT` (`bps`) menggunakan pembulatan ke atas integer `(subtotal * value + 9999) // 10000` (*ceiling*) alih-alih pembulatan ke bawah `(subtotal * value) // 10000` (*floor*). Tampak saat `subtotal * value` tidak habis dibagi `10000`. | **`SPEC.md` Bagian 5** & **`ADR-002`** (Pembulatan diskon persen wajib *floor*) | API data-driven / boundary calculation test |
| `BUG_SLOW_CATALOG` | [`backend/app/services/catalog_service.py`](../backend/app/services/catalog_service.py) — `list_products` (`# BUG_INJECTION` baris 98) | `GET /products` memakai predikat SQL *non-sargable* yang mematikan index `ix_products_category_active` serta menjalankan loop N+1 query agregasi `order_items` + `pg_sleep(0.012)` untuk setiap baris produk pada halaman aktif (~`240–300ms` pada 20 item). Isi JSON tetap valid tetapi latensi melonjak tajam. | **Desain Performa & Index Katalog (`ADR-007`)** | k6 performance threshold (`p(95)`) |
| `BUG_STATE_SKIP` | [`backend/app/services/order_state.py`](../backend/app/services/order_state.py) — `validate_order_transition` (`# BUG_INJECTION` baris 127) | Mengizinkan transisi langsung `PAID -> COMPLETED` pada `POST /orders/{id}/status` (`CS`/`ADMIN`) dengan melompati status `PROCESSING`. *(Normal: ditolak `409 INVALID_STATE_TRANSITION`)*. | **`SPEC.md` Bagian 3** & **`ADR-009`** (Tabel transisi state machine order) | API state machine negative transition test |

---

## 3. Cara Mengaktifkan & Menonaktifkan Bug Flag

### Cara A: Via Test Hook `POST /test/bugs` & `GET /test/bugs` (Runtime, Tanpa Restart)

Membutuhkan `APP_ENV != production` dan header `X-Test-Secret`.

```bash
# 1. Periksa status ke-8 flag saat ini
curl http://localhost:8000/test/bugs \
  -H "X-Test-Secret: change-me-local-test-secret"

# 2. Aktifkan satu atau beberapa bug flag secara runtime
curl -X POST http://localhost:8000/test/bugs \
  -H "X-Test-Secret: change-me-local-test-secret" \
  -H "Content-Type: application/json" \
  -d '{
    "flags": {
      "BUG_WRONG_ROUNDING": true
    }
  }'

# 3. Bersihkan seluruh runtime override kembali ke nilai dasar environment container
curl -X POST http://localhost:8000/test/bugs \
  -H "X-Test-Secret: change-me-local-test-secret" \
  -H "Content-Type: application/json" \
  -d '{"reset": true}'
```

### Cara B: Via Environment Variable Container (Untuk CI `mutation-proof`)

Saat menjalankan container backend di CI untuk membuktikan bahwa test suite Anda gagal (*merah*) ketika suatu bug aktif:

```bash
BUG_DOUBLE_CHARGE=true docker compose up -d backend
```

> **Catatan Ruang Lingkup:**
> Sesuai roadmap proyek, suite `pytest` internal backend di `backend/tests/` **sengaja tidak berisi test yang mengaktifkan dan menangkap ke-8 bug bisnis di atas** — penulisan test API, E2E Playwright, dan k6 yang menangkap ke-8 bug tersebut adalah bagian utama portofolio QA pada **Tahap B**.
