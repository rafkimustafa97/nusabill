# Batasan Sistem & Penyederhanaan yang Disengaja (`docs/KNOWN_LIMITATIONS.md`)

Dokumen ini mencatat secara transparan kapabilitas di [`docs/SPEC.md`](./SPEC.md) yang **sengaja ditangguhkan ke Tahap C (Pembayaran Multi-Metode `Fase 7B..7H`)** maupun **penyederhanaan arsitektural** yang dipilih agar aplikasi inti Tahap A deterministik dan stabil diuji.

---

## 1. Fitur `SPEC.md` yang Ditangguhkan ke Tahap C (`C1` s/d `C10`)

Skema database 14 tabel di migrasi `0001_initial_schema` sudah menyiapkan tabel dan kolom untuk fitur-fitur di bawah ini sejak awal (`payment_method_config`, `payment_attempts.fee/paid_amount`, `payment_events.amount`, `refunds.refund_destination`), namun logika runtime & endpoint simulatornya baru dibangun setelah Tahap B hijau di CI (`ADR-011` #4):

| # | Aturan di `docs/SPEC.md` | Status di Tahap A (`v0.1.0`) | Rencana Tahap C |
|---:|---|---|---|
| 1 | **Metode Eksternal Asinkron (`VA`, `QRIS`, `REDIRECT` e-Wallet, `KARTU`, `GERAI`, `MANUAL`)** | Pembayaran order & top-up di Tahap A memakai metode instan `WALLET` (`FakeGateway` 4 mode). | Sub-fase `7B`..`7G` (`C1`..`C8`) menambahkan simulator `/fake-gateway/*` per channel. |
| 2 | **`BR-14` — Kurang Bayar & Lebih Bayar VA (`ADJUSTMENT`)** | Kolom `paid_amount` tersedia; belum ada pembayaran parsial VA di Tahap A. | Diimplementasikan pada simulator VA (`C3` / `7C`). |
| 3 | **`BR-15` — Dana Eksternal Masuk Setelah Order `EXPIRED` (`ADJUSTMENT`)** | Pada Tahap A (`WALLET`), saldo belum dipotong saat `PENDING`, sehingga callback `PAID` terlambat pada order `EXPIRED` mencatat `AuditLog(LATE_CALLBACK_ON_EXPIRED_ORDER)` & menjaga order tetap `EXPIRED` (`ORDER_NOT_PAYABLE_EXPIRED`). Pengkreditan dana eksternal ke `ADJUSTMENT` aktif saat ada dana eksternal masuk di Tahap C (`7F`). | Diperluas penuh pada `C6` (`7F`). |
| 4 | **`BR-17` & `BR-19` — Konfigurasi Channel & Biaya Layanan (`fee > 0`)** | Pada pembayaran `WALLET`, `fee = 0` (`amount == orders.total`); kode error `PAYMENT_METHOD_INACTIVE` & `PAYMENT_ATTEMPT_NOT_PENDING` dicadangkan untuk Tahap C. | Diaktifkan pada `C1`..`C6`. |
| 5 | **`BR-20` — Split Payment Multi-Attempt** | Pembayaran Tahap A menggunakan 1 pelunasan penuh `WALLET` (atau pelunasan langsung `Rp0` bila diskon promo `100%`). | Diaktifkan pada `C8` (`7G`). |
| 6 | **`BR-21` — Refund Asinkron ke `ORIGINAL_METHOD`** | Seluruh refund Tahap A dikembalikan instan ke saldo `WALLET` (`refund_destination = WALLET`) saat `approve`. | Refund asinkron ke metode asal dibangun pada `C8` (`7G`). |
| 7 | **`BR-22` — Endpoint Laporan Rekonsiliasi Harian** | Integritas data rekonsiliasi sudah dijaga (`payment_attempts` asli tetap `PAID` saat refund & `GET /test/invariants` memeriksa konsistensi wallet vs ledger); endpoint laporan harian dibangun di `7G`. | Dibangun pada `C8` (`7G`). |

---

## 2. Penyederhanaan Arsitektural & Konsekuensi Operasional Pengujian

1. **State Runtime `/test/*` Berada di Memori Proses (`Single-Worker Requirement`):**
   - Offset waktu virtual (`POST /test/clock`), mode Fake Gateway (`POST /test/payment-mode`), dan runtime override bug (`POST /test/bugs`) disimpan di memori proses Python (`ADR-006`, `ADR-011`, `ADR-015`, `ADR-016`).
   - Backend pada lingkungan uji (`development`/`test`/`ci`) **wajib dijalankan dengan `--workers 1`** agar seluruh request membaca state `/test/*` yang sama.
2. **Interaksi `POST /test/clock` dengan Klaim `exp` & `iat` JWT (`ADR-006`):**
   - Verifikasi JWT membaca jam virtual `clock.now()` yang sama dengan aturan bisnis.
   - **Konsekuensi penting bagi pembuat test:** Karena TTL Access Token adalah **`15 menit` (`900` detik)**, jika sebuah test login pada `t = 0` lalu memajukan `/test/clock` sejauh `>= 900` detik (mis. `+901s` untuk uji expire order atau `+7 hari` untuk uji refund window), maka **access token lama ikut kedaluwarsa (`401 UNAUTHORIZED`)** — test harus memanggil `POST /auth/refresh` atau `POST /auth/login` ulang setelah menggeser jam! Memundurkan jam ke sebelum `iat` token juga membuat token ditolak.
3. **Top-Up Wallet Bersifat Stub Instan (`POST /wallet/topup`):**
   - Langsung membuat `PaymentAttempt(purpose=TOPUP, status=PAID)` dan mengkredit `wallet_ledger(TOPUP)` dalam satu transaksi setelah lolos batas `Rp10.000..Rp10.000.000`/transaksi dan `Rp20.000.000`/hari UTC (`BR-18`). Top-up multi-metode asinkron baru hadir di `7F`.
4. **Faktur Berformat HTML Siap Cetak (`text/html`), Bukan Binary PDF:**
   - `GET /orders/{id}/invoice` merender dokumen HTML lengkap dengan `data-testid="invoice-*"` dan header `X-Content-Type-Options: nosniff` agar mudah diverifikasi di API test maupun Playwright tanpa ketergantungan binary renderer PDF.
5. **Tidak Ada Pengiriman Email / OTP Eksternal:**
   - Akun hasil `POST /auth/register` langsung berstatus `ACTIVE` dengan wallet `Rp0`, dan perubahan password dilakukan lewat `POST /auth/change-password`.
6. **Kuota Promo Bersifat Global (`promos.quota`), Bukan Per-Pelanggan:**
   - Satu pelanggan dapat menggunakan kode promo yang sama pada beberapa order berbeda selama `promos.used < promos.quota` dan syarat periode/`min_spend` terpenuhi.
