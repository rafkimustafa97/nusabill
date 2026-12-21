# Ringkasan Spesifikasi Kebutuhan Perangkat Lunak (`docs/SRS_RINGKAS.md`)

Dokumen ini merangkum kebutuhan fungsional (**Functional Requirements / `FR-*`**) aplikasi inti **NusaBill (Tahap A: Fase 0–13)** berdasarkan kode sumber aktual, [`docs/SPEC.md`](./SPEC.md), dan [`docs/DECISIONS.md`](./DECISIONS.md) (`ADR-001` s/d `ADR-018`).

> **Catatan Ruang Lingkup:** Dokumen ini adalah spesifikasi sistem (bahan baku analisis kebutuhan), bukan dokumen rencana pengujian. Kapabilitas pembayaran asinkron multi-metode (`VA`, `QRIS`, `E-Wallet Redirect`, `Split Payment`, `Original-Method Refund`, dan `Daily Reconciliation`) dicantumkan terpisah di Bagian 10 sebagai ruang lingkup **Tahap C (`Fase 7B–7H`)**.

---

## 1. Modul Sistem & Observabilitas (`FR-001` – `FR-003`)

- **`FR-001` Pemeriksaan Kesiapan Sistem & Database (`GET /health`)**
  - **Aturan Terkait:** `ADR-005`
  - **Acceptance Criteria:**
    - *Given* aplikasi FastAPI sedang berjalan, *When* klien memanggil `GET /health` saat PostgreSQL merespons `SELECT 1`, *Then* sistem mengembalikan `200 OK` dengan `{"status": "ok", "database": "ok"}`.
    - *Given* koneksi PostgreSQL terputus, *When* klien memanggil `GET /health`, *Then* sistem mengembalikan `503 SERVICE_UNAVAILABLE` berformat `{code, message, details}`.
- **`FR-002` Identifikasi Versi Build (`GET /version`)**
  - **Aturan Terkait:** Fase 0, `ADR-005`
  - **Acceptance Criteria:**
    - *Given* variabel environment `GIT_SHA` dan `APP_ENV` terkonfigurasi, *When* klien memanggil `GET /version`, *Then* sistem mengembalikan `200 OK` berisi `{git_sha, environment}`.
- **`FR-003` Pelacakan `X-Request-Id` &Amplop Error Seragam**
  - **Aturan Terkait:** `SPEC.md` Bagian 7, `ADR-005`
  - **Acceptance Criteria:**
    - *Given* request HTTP masuk dengan atau tanpa header `X-Request-Id`, *When* server menghasilkan response sukses maupun gagal, *Then* setiap response menyertakan header `X-Request-Id` valid (`1..64` karakter `[A-Za-z0-9._:-]`, atau UUID v4 baru bila header tidak valid/kosong) dan setiap respons gagal berformat `{"code": "...", "message": "...", "details": {...}}`.

---

## 2. Modul Autentikasi, Sesi, & RBAC (`FR-004` – `FR-009`)

- **`FR-004` Registrasi Akun Pelanggan (`POST /auth/register`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 1–2, `ADR-006`
  - **Acceptance Criteria:**
    - *Given* email belum terdaftar dan password `>= 8` karakter mengandung huruf serta angka, *When* klien mengirim `POST /auth/register`, *Then* sistem menormalisasi email menjadi huruf kecil, membuat user ber-role `CUSTOMER` (`ACTIVE`) beserta baris `wallets(balance=0)` dalam satu transaksi, dan mengembalikan `201 Created`.
    - *Given* email sudah terdaftar (case-insensitive), *When* klien mengirim `POST /auth/register`, *Then* sistem menolak dengan `409 CONFLICT`.
- **`FR-005` Login & Penguncian Akun Brute-Force (`POST /auth/login`)**
  - **Aturan Terkait:** `BR-08`, `BR-10`, `ADR-006`
  - **Acceptance Criteria:**
    - *Given* akun `ACTIVE` dan tidak terkunci, *When* kredensial benar dikirim ke `POST /auth/login`, *Then* sistem mereset `failed_login_count = 0`, menerbitkan access token JWT (TTL 15 menit) dan refresh token (TTL 7 hari, disimpan hash-nya di `refresh_tokens`), mencatat `ADMIN_LOGIN` di `audit_logs` khusus role `ADMIN`, serta mengembalikan `200 OK`.
    - *Given* email tidak ditemukan atau password salah (percobaan ke-1 s/d ke-4), *When* `POST /auth/login` dipanggil, *Then* sistem mengembalikan `401 AUTH_INVALID_CREDENTIALS` dengan pesan identik `"Invalid email or password."`.
    - *Given* user mengalami kegagalan login ke-5 berturut-turut, *When* `POST /auth/login` dipanggil, *Then* akun dikunci selama 15 menit (`locked_until = now + 15m`) dan sistem mengembalikan `423 AUTH_LOCKED` (dan tetap mengembalikan `423 AUTH_LOCKED` selama `locked_until > clock.now()`).
- **`FR-006` Rotasi Refresh Token & Deteksi Replay (`POST /auth/refresh`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 1, `ADR-001`, `ADR-006`
  - **Acceptance Criteria:**
    - *Given* refresh token aktif, belum dicabut, dan belum kedaluwarsa, *When* `POST /auth/refresh` dipanggil, *Then* token lama ditandai `revoked_at` dan ditautkan ke `replaced_by_id` token baru, lalu pasangan token baru dikembalikan (`200 OK`).
    - *Given* refresh token yang sudah pernah dirotasi (`replaced_by_id IS NOT NULL`) dikirim ulang, *When* `POST /auth/refresh` dipanggil, *Then* seluruh refresh token aktif milik user tersebut dicabut dan sistem mengembalikan `401 UNAUTHORIZED`.
- **`FR-007` Logout & Pencabutan Sesi (`POST /auth/logout`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 1, `ADR-006`
  - **Acceptance Criteria:**
    - *Given* sebuah refresh token dikirim ke `POST /auth/logout`, *When* token tersebut masih aktif, *Then* sistem mengisi `revoked_at = clock.now()` secara idempoten dan mengembalikan `200 OK`.
- **`FR-008` Penggantian Password (`POST /auth/change-password`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 1, `ADR-006`
  - **Acceptance Criteria:**
    - *Given* pengguna terautentikasi mengirim `current_password` benar dan `new_password` memenuhi kebijakan password, *When* `POST /auth/change-password` dipanggil, *Then* hash password diperbarui, seluruh refresh token aktif user dicabut, dan sistem mengembalikan `200 OK`.
- **`FR-009` Pembacaan Profil & Penegakan RBAC (`GET /me`, `require_role`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 2, `ADR-006`
  - **Acceptance Criteria:**
    - *Given* request tanpa Bearer token atau token kedaluwarsa/rusak, *When* mengakses endpoint terproteksi, *Then* sistem mengembalikan `401 UNAUTHORIZED`.
    - *Given* user berstatus `SUSPENDED` atau role tidak diizinkan pada endpoint tersebut, *When* mengakses endpoint terproteksi, *Then* sistem mengembalikan `403 FORBIDDEN`.

---

## 3. Modul Katalog Produk (`FR-010` – `FR-012`)

- **`FR-010` Penjelajahan, Pencarian, Filter, & Sort Katalog (`GET /products`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 1–2, `ADR-007`
  - **Acceptance Criteria:**
    - *Given* pengguna terautentikasi memanggil `GET /products` dengan filter `q`, `category`, `min_price`, `max_price`, `sort` (`name`, `price_asc`, `price_desc`), `page >= 1`, dan `1 <= page_size <= 100`, *When* role adalah `CUSTOMER` atau `CS`, *Then* sistem hanya mengembalikan produk `active = true` terurut deterministik dengan *tie-breaker* `sku ASC`.
    - *Given* role pengguna adalah `ADMIN`, *When* memanggil `GET /products`, *Then* produk `active = true` maupun `active = false` dikembalikan.
- **`FR-011` Pembacaan Detail Produk (`GET /products/{id}`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 2, `ADR-007`
  - **Acceptance Criteria:**
    - *Given* produk berstatus `active = false`, *When* `CUSTOMER` atau `CS` memanggil `GET /products/{id}`, *Then* sistem mengembalikan `404 NOT_FOUND` (sedangkan `ADMIN` menerima `200 OK`).
- **`FR-012` Pengelolaan Produk oleh Admin (`POST`, `PUT`, `DELETE /admin/products/*`)**
  - **Aturan Terkait:** `BR-10`, `ADR-007`
  - **Acceptance Criteria:**
    - *Given* aktor adalah `ADMIN` mengirim SKU valid (`^[A-Z0-9_-]{2,64}$`), `price > 0`, dan `validity_days > 0`, *When* menambah/mengubah/menghapus produk, *Then* SKU dinormalisasi uppercase, `DELETE` melakukan soft delete (`active = false`), dan baris `PRODUCT_CREATE` / `PRODUCT_UPDATE` / `PRODUCT_DELETE` tercatat di `audit_logs` dalam transaksi yang sama.

---

## 4. Modul Wallet & Buku Besar (`FR-013` – `FR-015`)

- **`FR-013` Pembacaan Saldo & Mutasi Wallet (`GET /me/wallet`, `GET /me/ledger`)**
  - **Aturan Terkait:** `BR-09`, `ADR-008`
  - **Acceptance Criteria:**
    - *Given* aktor adalah `CUSTOMER`, *When* memanggil `GET /me/wallet` dan `GET /me/ledger`, *Then* sistem menampilkan saldo integer Rupiah yang sama dengan `SUM(wallet_ledger.amount)` serta daftar mutasi berpaginasi terurut `created_at DESC, id DESC`.
- **`FR-014` Top-Up Saldo Instan & Batas Transaksi/Harian (`POST /wallet/topup`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 1, `BR-02`, `BR-09`, `BR-18`, `ADR-008`
  - **Acceptance Criteria:**
    - *Given* `CUSTOMER` mengirim `amount` dalam rentang `Rp10.000..Rp10.000.000` dan total top-up `PAID` hari tersebut (UTC) tidak melebihi `Rp20.000.000`, *When* `POST /wallet/topup` dipanggil, *Then* di bawah kunci `SELECT ... FOR UPDATE` dibuat `PaymentAttempt(TOPUP, PAID)` dan `WalletLedger(TOPUP, +amount)` serta saldo bertambah atomik.
    - *Given* nominal di luar `Rp10.000..Rp10.000.000` atau melampaui batas harian `Rp20.000.000` UTC, *When* `POST /wallet/topup` dipanggil, *Then* sistem menolak dengan `422 PAYMENT_AMOUNT_OUT_OF_RANGE`.
- **`FR-015` Penguncian Baris Debit Anti-Saldo Negatif**
  - **Aturan Terkait:** `BR-01`, `BR-09`, `ADR-008`
  - **Acceptance Criteria:**
    - *Given* dua transaksi pembelian paralel memperebutkan saldo wallet yang hanya cukup untuk satu transaksi, *When* keduanya dieksekusi bersamaan, *Then* penguncian `SELECT ... FOR UPDATE` pada baris `wallets` memastikan tepat satu transaksi berhasil dan transaksi lainnya gagal `409 INSUFFICIENT_BALANCE` tanpa pernah menghasilkan saldo negatif.

---

## 5. Modul Order, State Machine, & Promo (`FR-016` – `FR-021`)

- **`FR-016` Pembuatan Order oleh Customer atau CS Atas Nama Customer (`POST /orders`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 2–3, `ADR-009`
  - **Acceptance Criteria:**
    - *Given* `CUSTOMER` mengirim daftar `items` (`product_id`, `qty > 0`) tanpa `customer_id`, *When* `POST /orders` dipanggil, *Then* sistem mengabaikan harga dari klien, menghitung `subtotal` dari harga produk aktif di DB, menggabungkan item ber-`product_id` sama, dan membuat order berstatus `PENDING_PAYMENT` (`expires_at = now + 15m`) atau `DRAFT` (bila `as_draft = true`) dengan `201 Created`.
    - *Given* `CS` atau `ADMIN` membuat order, *When* menyertakan `customer_id` milik `CUSTOMER` berstatus `ACTIVE`, *Then* order tercatat dengan `user_id = customer_id` dan `created_by = actor.id`. (`CUSTOMER` yang mengirim `customer_id` ditolak `403 FORBIDDEN`).
- **`FR-017` Isolasi Pembacaan Daftar & Detail Order (`GET /orders`, `GET /orders/{id}`)**
  - **Aturan Terkait:** `BR-07`, `ADR-009`
  - **Acceptance Criteria:**
    - *Given* `CUSTOMER` mengakses `GET /orders/{id}` milik customer lain, *When* request diproses, *Then* sistem mengembalikan `404 NOT_FOUND` (sedangkan `CS` dan `ADMIN` dapat membaca seluruh order).
- **`FR-018` Pengajuan Draft, Pembatalan, & Kedaluwarsa Order (`submit`, `cancel`, `run-expiry`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 3, `BR-04`, `ADR-009`
  - **Acceptance Criteria:**
    - *Given* order berstatus `DRAFT`, *When* pemilik atau staf memanggil `POST /orders/{id}/submit`, *Then* status berpindah ke `PENDING_PAYMENT` dengan `expires_at = clock.now() + 15 menit`.
    - *Given* order berstatus `DRAFT` atau `PENDING_PAYMENT` belum melewati `expires_at`, *When* `POST /orders/{id}/cancel` dipanggil, *Then* status berpindah ke `CANCELLED`.
    - *Given* order `PENDING_PAYMENT` telah mencapai `expires_at <= clock.now()`, *When* job kedaluwarsa dijalankan (atau saat dicoba dibayar/dibatalkan/dipasang promo), *Then* order otomatis berpindah ke `EXPIRED`.
- **`FR-019` Progres Pemenuhan Order oleh Staf (`POST /orders/{id}/status`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 3, `ADR-009`
  - **Acceptance Criteria:**
    - *Given* order berstatus `PAID`, *When* `CS` atau `ADMIN` memanggil `POST /orders/{id}/status` dengan `{"status": "PROCESSING"}` lalu `{"status": "COMPLETED"}`, *Then* status bergerak berurutan melalui tabel transisi tunggal; percobaan melompat `PAID -> COMPLETED` langsung ditolak `409 INVALID_STATE_TRANSITION`.
- **`FR-020` Pemasangan & Pelepasan Kode Promo pada Order (`POST /orders/{id}/apply-promo`, `DELETE /orders/{id}/promo`)**
  - **Aturan Terkait:** `BR-03`, `SPEC.md` Bagian 5, `ADR-002`, `ADR-010`
  - **Acceptance Criteria:**
    - *Given* order berstatus `DRAFT` atau `PENDING_PAYMENT` aktif, *When* kode promo dievaluasi, *Then* sistem memvalidasi berurutan: tidak ada/nonaktif (`404 NOT_FOUND`) -> di luar `[valid_from, valid_to]` (`422 PROMO_EXPIRED`) -> `used >= quota` (`422 PROMO_QUOTA_EXHAUSTED`) -> `subtotal < min_spend` (`422 PROMO_MIN_SPEND`).
    - *Given* promo valid, *When* diterapkan, *Then* diskon `PERCENT` dihitung `floor(subtotal * value / 10000)` dibatasi `max_discount` (bila tidak null) dan `subtotal`, sedangkan `FIXED` dihitung `min(value, subtotal)`, tanpa menaikkan `promos.used` sebelum order `PAID`.
- **`FR-021` Pengelolaan Kode Promo oleh Admin (`GET`, `POST`, `PUT`, `DELETE /admin/promos*`)**
  - **Aturan Terkait:** `BR-10`, `ADR-002`, `ADR-010`
  - **Acceptance Criteria:**
    - *Given* `ADMIN` mengelola promo, *When* membuat/mengubah/menonaktifkan promo, *Then* sistem menegakkan `valid_to > valid_from`, `PERCENT` dalam `1..10000 bps`, `max_discount = null` untuk `FIXED`, `quota >= used`, dan mencatat `PROMO_CREATE` / `PROMO_UPDATE` / `PROMO_DELETE` di `audit_logs`.

---

## 6. Modul Pembayaran FakeGateway, Idempotency, & Callback (`FR-022` – `FR-023`)

- **`FR-022` Pembayaran Order dengan Saldo Wallet & Idempotency (`POST /orders/{id}/pay`)**
  - **Aturan Terkait:** `BR-01`, `BR-02`, `BR-09`, `BR-16`, `ADR-010`, `ADR-011`
  - **Acceptance Criteria:**
    - *Given* order `PENDING_PAYMENT` belum kedaluwarsa dan header wajib `Idempotency-Key` disertakan, *When* mode gateway `success` dan saldo cukup, *Then* sistem mengunci `Order -> Promo -> Wallet`, menaikkan `promos.used += 1`, mendebit `WalletLedger(PURCHASE, -total)`, membuat `PaymentAttempt(PAID)` + `PaymentEvent`, mengubah order ke `PAID`, dan menerbitkan `Invoice` secara atomik.
    - *Given* `Idempotency-Key` dan payload yang sama dikirim ulang, *When* `POST /orders/{id}/pay` dipanggil, *Then* sistem mengembalikan hasil attempt sebelumnya tanpa mendebit ulang; bila payload berbeda untuk key yang sama, sistem menolak dengan `409 IDEMPOTENCY_CONFLICT`.
    - *Given* mode gateway `fail` atau `timeout`, *When* `POST /orders/{id}/pay` dipanggil, *Then* attempt tercatat `FAILED`, saldo & kuota promo tidak berubah, dan order tetap `PENDING_PAYMENT`; sedangkan pada mode `delayed-callback`, attempt berstatus `PENDING` menunggu callback.
- **`FR-023` Pemrosesan Webhook Callback HMAC (`POST /payments/callback`)**
  - **Aturan Terkait:** `BR-11`, `BR-12`, `BR-13`, `BR-15`, `ADR-003`, `ADR-011`
  - **Acceptance Criteria:**
    - *Given* callback masuk dengan `X-Webhook-Signature` tidak cocok HMAC-SHA256, *When* `POST /payments/callback` dipanggil, *Then* sistem menyimpan baris forensik `payment_events(signature_valid=false, processing_result="REJECTED_INVALID_SIGNATURE")` dan mengembalikan `401 WEBHOOK_SIGNATURE_INVALID` tanpa mengubah attempt/order.
    - *Given* signature valid, *When* `(provider, provider_event_id)` sudah pernah diproses, *Then* sistem mengembalikan respons idempoten (`duplicate=true`); dan bila attempt sudah berada di status terminal (`PAID`, `FAILED`, dll.), status tidak pernah mundur (`IGNORED_TERMINAL_*`).

---

## 7. Modul Invoice & Refund (`FR-024` – `FR-026`)

- **`FR-024` Penerbitan Otomatis & Render HTML Invoice (`GET /orders/{id}/invoice`)**
  - **Aturan Terkait:** `BR-07`, `ADR-012`
  - **Acceptance Criteria:**
    - *Given* sebuah order beralih ke `PAID`, *When* transaksi pelunasan selesai, *Then* nomor invoice unik bulanan `NB-YYYYMM-XXXXXX` diterbitkan otomatis di bawah PostgreSQL advisory lock.
    - *Given* pengguna berhak memanggil `GET /orders/{id}/invoice`, *When* order memiliki invoice, *Then* sistem mengembalikan HTML siap cetak dengan header `X-Content-Type-Options: nosniff` (`404 NOT_FOUND` bila belum dibayar atau milik customer lain).
- **`FR-025` Pengajuan Refund (`POST /orders/{id}/refund`, `GET /refunds`, `GET /refunds/{id}`)**
  - **Aturan Terkait:** `BR-05`, `BR-07`, `ADR-004`, `ADR-012`
  - **Acceptance Criteria:**
    - *Given* order berstatus `PAID` atau `COMPLETED` dengan `total > 0`, belum pernah memiliki baris refund, dan `clock.now() - paid_at <= 7 hari` (inklusif), *When* pemilik order atau staf mengirim `reason` tidak kosong ke `POST /orders/{id}/refund`, *Then* status order menjadi `REFUND_REQUESTED` dan baris `refunds(REQUESTED, amount=order.total)` dibuat (`201 Created`).
    - *Given* umur pembayaran `> 7 hari`, *When* pengajuan refund dikirim, *Then* ditolak `422 REFUND_WINDOW_EXPIRED`; bila sudah ada refund aktif ditolak `409 REFUND_ALREADY_EXISTS`; dan bila order sudah `REFUND_REJECTED`/`REFUNDED` ditolak `409 INVALID_STATE_TRANSITION`.
- **`FR-026` Keputusan Approve & Reject Refund (`POST /refunds/{id}/approve`, `POST /refunds/{id}/reject`)**
  - **Aturan Terkait:** `BR-06`, `BR-09`, `BR-10`, `BR-21`, `BR-23`, `ADR-012`, `ADR-014`
  - **Acceptance Criteria:**
    - *Given* refund berstatus `REQUESTED` dan staf pemutus bukan orang yang mengajukan (`staff.id != requested_by`), *When* `CS` meng-approve nominal `<= Rp500.000` atau `ADMIN` meng-approve nominal berapa pun, *Then* sistem mengembalikan kuota promo (`used -= 1`), mengkredit `WalletLedger(REFUND, +amount)`, mengubah order ke `REFUNDED`, dan mencatat `REFUND_APPROVE` di `audit_logs`.
    - *Given* `CS` mencoba meng-approve refund `> Rp500.000`, *When* `approve` dipanggil, *Then* ditolak `403 REFUND_LIMIT_EXCEEDED` (namun `CS` tetap diizinkan melakukan `reject` dengan alasan wajib pada nominal berapa pun). Bila `staff.id == requested_by`, keputusan ditolak `403 FORBIDDEN`.

---

## 8. Modul Administrasi, Direktori CS, & Audit Log (`FR-027` – `FR-029`)

- **`FR-027` Pencarian Direktori Customer untuk Staf (`GET /customers`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 2, `ADR-013`
  - **Acceptance Criteria:**
    - *Given* aktor adalah `CS` atau `ADMIN`, *When* memanggil `GET /customers` dengan filter `q` dan `status`, *Then* sistem hanya mengembalikan akun ber-role `CUSTOMER` tanpa mengekspos akun staf maupun `password_hash`.
- **`FR-028` Manajemen Role & Status Pengguna oleh Admin (`GET /admin/users`, `PATCH /admin/users/{id}`)**
  - **Aturan Terkait:** `SPEC.md` Bagian 2, `BR-10`, `ADR-013`
  - **Acceptance Criteria:**
    - *Given* `ADMIN` mengubah `role` atau `status` akun pengguna lain di `PATCH /admin/users/{id}`, *Then* perubahan disimpan, seluruh refresh token dicabut bila diubah ke `SUSPENDED`, counter lockout direset bila diaktifkan kembali ke `ACTIVE`, wallet dibuat bila role diubah ke `CUSTOMER`, dan `USER_UPDATE` dicatat di `audit_logs` (request *no-op* tidak menulis duplikat audit).
    - *Given* `ADMIN` mencoba menurunkan role dirinya sendiri menjadi non-Admin atau men-suspend akunnya sendiri, *When* `PATCH /admin/users/{self_id}` dipanggil, *Then* ditolak `403 FORBIDDEN`.
- **`FR-029` Pembacaan Jejak Audit Immutable (`GET /admin/audit-logs`)**
  - **Aturan Terkait:** `BR-10`, `ADR-013`
  - **Acceptance Criteria:**
    - *Given* aktor adalah `ADMIN`, *When* memanggil `GET /admin/audit-logs` dengan filter `actor_id`, `action`, `entity_type`, `entity_id`, `date_from`, `date_to`, *Then* daftar jejak audit dikembalikan secara *read-only* dan database menolak keras operasi `UPDATE`/`DELETE` melalui trigger PostgreSQL.

---

## 9. Modul Testability Hooks, Bug Injection, & Antarmuka Web (`FR-030` – `FR-032`)

- **`FR-030` Endpoint Determinisme Pengujian (`/test/*`)**
  - **Aturan Terkait:** `ADR-008`, `ADR-015`, `ADR-018`
  - **Acceptance Criteria:**
    - *Given* `APP_ENV` bukan `production`/`demo` dan header `X-Test-Secret` cocok secara *constant-time*, *When* endpoint `/test/reset`, `/test/seed`, `/test/clock`, `/test/run-expiry`, `/test/payment-mode`, `/test/invariants`, atau `/test/bugs` dipanggil, *Then* operasi test dieksekusi secara deterministik; bila syarat tidak terpenuhi, server selalu mengembalikan `404 NOT_FOUND`.
- **`FR-031` Feature Flag Bug Injection (`BUG_*`)**
  - **Aturan Terkait:** `ADR-016`, `ADR-018`, [`docs/BUG_INJECTION.md`](./BUG_INJECTION.md)
  - **Acceptance Criteria:**
    - *Given* seluruh 8 flag `BUG_*` dalam keadaan default `OFF` (atau saat `APP_ENV` adalah `production`/`demo`), *When* aplikasi dijalankan, *Then* perilaku aplikasi berjalan normal sesuai spesifikasi tanpa efek samping.
- **`FR-032` Antarmuka Pengguna Multi-Role Next.js (`15` Halaman + BFF `httpOnly`)**
  - **Aturan Terkait:** `ADR-017`, `LSN-005`, [`docs/UI_FLOWS.md`](./UI_FLOWS.md), [`docs/UI_TESTIDS.md`](./UI_TESTIDS.md)
  - **Acceptance Criteria:**
    - *Given* pengguna mengakses aplikasi web Next.js pada desktop maupun lebar mobile `375px`, *When* pengguna login, *Then* token disimpan di cookie `httpOnly`, menu navigasi hanya menampilkan halaman sesuai role, akses langsung ke URL milik role lain merender halaman `403 FORBIDDEN` eksplisit tanpa redirect diam-diam, dan seluruh elemen interaktif memiliki atribut `data-testid`.

---

## 10. Daftar Kebutuhan yang Ditunda ke Tahap C (Pembayaran Multi-Metode)

Kebutuhan di bawah ini sudah memiliki dukungan kolom skema database sejak Fase 1, namun logika runtime-nya baru akan diaktifkan pada **Tahap C (`C1`–`C10`)**:
- Simulator metode asinkron `VA`, `QRIS`, `E-Wallet Redirect`, `Kartu`, `Gerai/OTC`, dan `Transfer Manual` (`BR-14`, `BR-16`, `BR-17`).
- Perhitungan biaya metode pembayaran (`fee > 0`) berbasis `payment_method_config` (`BR-19`) dan top-up multi-metode asinkron (`BR-18` penuh).
- Kredit saldo `ADJUSTMENT` otomatis untuk uang eksternal yang masuk setelah order `EXPIRED` (`BR-15` eksternal) serta pembayaran terpisah / *split payment* (`BR-20`).
- Refund asinkron ke metode pembayaran asal (`ORIGINAL_METHOD`, `BR-21` lanjutan) dan laporan rekonsiliasi harian (`BR-22`).
