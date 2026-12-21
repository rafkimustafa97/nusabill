# Batasan Sistem & Penyederhanaan yang Disengaja (KNOWN_LIMITATIONS) — NusaBill (Tahap A)

Dokumen ini mencatat secara jujur fitur yang **sengaja belum diimplementasikan di Tahap A** (karena dijadwalkan untuk **Tahap C: Multi-Metode Pembayaran**) maupun **penyederhanaan arsitektural** yang sengaja dipilih agar NusaBill deterministik dan mudah diuji sebagai test subject QA automation.

---

## 1. Fitur `SPEC.md` yang Ditangguhkan ke Tahap C (`C1` s/d `C10`)

Fondasi skema database untuk fitur-fitur di bawah ini (`payment_method_config`, kolom `fee` & `paid_amount` pada `payment_attempts`, enum `VA_BCA`, `VA_BNI`, `QRIS`, `EWALLET_GOPAY`, `EWALLET_OVO`, `CARD`, serta `REFUND_PENDING`/`REFUND_FAILED`) **sudah ada di migrasi `0001`**, tetapi endpoint dan logika runtime-nya baru diaktifkan pada Tahap C (`ADR-011` #4):

| # | Referensi `SPEC.md` | Status di Tahap A (`v0.1.0`) | Rencana Tahap C |
|---:|---|---|---|
| 1 | **`BR-14` & `BR-16` — Metode Pembayaran Non-Wallet (`VA_BCA`, `VA_BNI`, `QRIS`, `EWALLET_*`, `CARD`)** | `POST /orders/{id}/pay` hanya menerima `method = "WALLET"` (metode lain ditolak `422 VALIDATION_ERROR`). | Tahap `C1`..`C4` membuka alur VA, QRIS, e-Wallet redirect, dan kartu 3DS + simulator provider `/fake-gateway/*`. |
| 2 | **`BR-15` — Biaya Layanan (`fee_fixed` + `fee_rate_bps`)** | Metode `WALLET` memiliki `fee = 0`, sehingga `paid_amount == order.total` dan `invoices.fee == 0`. | Tahap `C1`..`C6` menghitung `fee = fee_fixed + floor(amount * fee_rate_bps / 10000)` per metode. |
| 3 | **`BR-17` — Toggle Admin `payment_method_config`, Batas `min_amount`/`max_amount`, & Jendela Maintenance** | Kode error `PAYMENT_METHOD_DISABLED` dan `PAYMENT_AMOUNT_OUT_OF_RANGE` sudah didefinisikan di `ErrorCode`, tetapi belum ada endpoint admin `/admin/payment-methods` di Tahap A. | Tahap `C6` menambahkan CRUD konfigurasi metode pembayaran dan validasi maintenance window. |
| 4 | **`BR-20` — Split Payment (`Wallet + 1 Metode Eksternal`)** | Pembayaran selalu tunggal (`100%` lewat `WALLET` setelah diskon promo). | Tahap `C5` mengimplementasikan pembayaran kombinasi saldo wallet + sisa tagihan eksternal beserta auto-release bila gagal. |
| 5 | **`BR-21` — Refund Asinkron (`REFUND_PENDING` / `REFUND_FAILED`)** | Seluruh refund yang disetujui langsung dikreditkan ke `wallets` dalam satu transaksi DB (`APPROVED` -> `REFUNDED`). | Tahap `C7` menambahkan refund ke metode asal vs kredit wallet instan + webhook hasil refund. |
| 6 | **`BR-22` — Rekonsiliasi Pembayaran Harian** | Rekonsiliasi di Tahap A diwakili oleh pemeriksaan invarian real-time `GET /test/invariants` (4 pemeriksaan: saldo vs ledger, `PAID` punya invoice, `REFUNDED` punya ledger `REFUND`, `used_count <= max_uses`). | Tahap `C8` menambahkan laporan rekonsiliasi harian antar catatan internal vs settlement fake provider. |
| 7 | **`BUG_*` Tambahan Multi-Metode (`4` Flag)** | Tahap A menyediakan `8` bug flag inti (`ADR-016`). | Tahap `C9` menambahkan `4` bug flag khusus multi-metode (`fee`, `split payment`, `VA reuse`, `refund double credit`). |

---

## 2. Penyederhanaan Arsitektural yang Disengaja

1. **State In-Memory Per-Worker untuk Test Hooks (`ClockService`, `FakeGatewayMode`, & Runtime `BugFlagService`):**
   - Pembekuan/penggeseran waktu (`POST /test/clock`), mode fake gateway (`POST /test/payment-mode`), dan override runtime bug (`POST /test/bugs`) disimpan di memori proses Python FastAPI (`ADR-006`, `ADR-015`, `ADR-016`).
   - **Konsekuensi:** Lingkungan pengujian (`APP_ENV=local|test|ci`) **wajib menjalankan Uvicorn dengan `--workers 1`** (sudah menjadi default di `docker-compose.yml`). Jika dijalankan multi-worker, perubahan state `/test/*` hanya mengenai satu worker.
2. **Jam Virtual (`ClockService`) vs Klaim `exp` JWT Standar:**
   - Seluruh logika bisnis domain (masa berlaku promo `valid_from`/`valid_until`, kedaluwarsa order `30 menit`, batas harian top-up UTC, jendela refund `7 hari`, dan `refresh_tokens.expires_at` di DB) membaca `clock.now()`.
   - Namun masa kedaluwarsa kriptografis access token JWT (`15 menit`) tetap diverifikasi terhadap jam sistem (`datetime.now(UTC)`) oleh library JWT agar menggeser `POST /test/clock` `+8 hari` saat menguji batas refund tidak serta-merta membuat token autentikasi penguji mati di tengah skenario.
3. **Top-Up Wallet Bersifat Instan (Stub Tanpa Gateway Eksternal):**
   - `POST /wallet/topup` langsung mengkredit saldo `wallets` dan menulis `wallet_ledger` (`TOPUP`) secara sinkron setelah lolos batas `BR-04` (`Rp 10.000..Rp 10.000.000` per transaksi, `Rp 20.000.000` per hari UTC), tanpa menunggu pembayaran eksternal.
4. **Format Faktur (`GET /orders/{id}/invoice`) adalah HTML Cetak, Bukan Binary PDF:**
   - Sesuai `docs/SPEC.md` Bagian 4 (*"HTML cetak; PDF opsional"*), endpoint invoice mengembalikan dokumen `text/html; charset=utf-8` deterministik yang siap dicetak dari browser dan mudah di-assert elemen DOM/angkanya tanpa parser binary PDF.
5. **Job Kedaluwarsa Order (`PENDING_PAYMENT -> EXPIRED`) Dipicu Eksplisit, Bukan Background Cron Otomatis:**
   - Tidak ada daemon background yang diam-diam mengubah status order setiap menit (yang dapat menimbulkan *flakiness* nondeterministik saat test berjalan).
   - Sebagai gantinya: (a) `POST /orders/{id}/pay` selalu memeriksa `order.expires_at <= clock.now()` secara real-time (`409 ORDER_EXPIRED`), dan (b) penyapuan massal status `PENDING_PAYMENT -> EXPIRED` dijalankan secara deterministik melalui `POST /test/run-expiry`.
6. **Tidak Ada Pengiriman Email / SMS / Push Notification Eksternal:**
   - Registrasi akun langsung aktif (`active = true`) tanpa verifikasi OTP email, dan tidak ada fitur "Lupa Password" via email; perubahan password dilakukan lewat `POST /auth/change-password` saat terautentikasi.
7. **Kuota Promo Bersifat Global (`max_uses`), Bukan Kuota Per-Pelanggan:**
   - Tabel `promos` melacak `used_count` terhadap `max_uses` secara global di seluruh sistem (`BR-12`). Tidak ada kolom `max_uses_per_user`, sehingga satu pelanggan dapat menggunakan kode promo yang sama pada beberapa order berbeda selama kuota global dan syarat promo masih terpenuhi.
8. **Pengajuan Refund Maksimal Satu Kali Per Order (`uq_refunds_order_id`):**
   - Sesuai `BR-19` (*full refund*, maksimal 1 pengajuan per order), jika pengajuan refund suatu order telah **ditolak** (`REFUND_REJECTED`), pelanggan maupun staf tidak dapat mengajukan refund kedua untuk order yang sama (`409 INVALID_STATE_TRANSITION` / `409 REFUND_ALREADY_EXISTS`).
