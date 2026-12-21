# Architectural & Schema Decisions (`docs/DECISIONS.md`)

Dokumen ini adalah sumber kebenaran pendamping [`docs/SPEC.md`](./SPEC.md) yang mencatat seluruh keputusan arsitektur, penyempurnaan fondasi, dan presisi skema database yang telah disetujui pemilik proyek.

---

## ADR-001: Penyertaan Tabel `refresh_tokens` di Migrasi Awal (Fase 1)
- **Tanggal:** 2026-12-09
- **Status:** Disetujui
- **Konteks:** `docs/SPEC.md` Bagian 1 menetapkan *"Refresh token 7 hari dan bisa dicabut"*, dan Fase 2 mewajibkan penyimpanan refresh token di database.
- **Keputusan:** Menyertakan tabel ke-14 `refresh_tokens` langsung di migrasi awal `0001_initial_schema`:
  - Menyimpan `token_hash` (`UNIQUE`, bukan token mentah) untuk mencegah kebocoran sesi bila DB terekspos.
  - Menyimpan `user_id` (`FK users.id ON DELETE CASCADE`), `expires_at`, `revoked_at`, `replaced_by_id` (`FK refresh_tokens.id` untuk jejak rotasi token), dan `created_at`.
  - Menambahkan index pada `user_id` dan `expires_at`.
- **Dampak:** Seluruh skema 14 tabel terkunci utuh sejak Fase 1 tanpa perlu migrasi tambahan di Fase 2.

---

## ADR-002: Satuan Basis Points (`bps`) Integer untuk Persentase Fee & Diskon Promo
- **Tanggal:** 2026-12-09 (Diperbarui pada Review Fase 1)
- **Status:** Disetujui
- **Konteks:** Konvensi wajib NusaBill melarang penggunaan `float` untuk perhitungan uang, sementara skenario nyata membutuhkan persentase desimal (contoh: fee QRIS `0,7%` pada Fase 7D).
- **Keputusan:**
  1. **`payment_method_config.fee_value`:**
     - `NONE`: wajib `0`.
     - `FLAT`: integer rupiah (`>= 0`).
     - `PERCENT`: integer **basis points** (`0..10000`, di mana `10000` = `100,00%`, `100` = `1,00%`, `70` = `0,70%`). Rumus perhitungan: `fee = (principal_amount * fee_value) // 10000` (ekuivalen `floor(principal_amount * fee_value / 10000)`).
  2. **`promos.value`:**
     - `FIXED`: integer rupiah (`> 0`). Rumus: `discount = min(value, subtotal)`.
     - `PERCENT`: integer **basis points** (`1..10000`, di mana `1000` = `10,00%`, `10000` = `100,00%`). Rumus perhitungan:
       - `raw_discount = (subtotal * value) // 10000`
       - Dibatasi `max_discount` **hanya bila `max_discount IS NOT NULL`**: `capped = min(raw_discount, max_discount) if max_discount is not None else raw_discount`
       - Selalu dibatasi tidak melebihi subtotal: `discount = min(capped, subtotal)`.
- **Dampak:** Seluruh perhitungan uang, diskon, dan fee 100% menggunakan operasi integer deterministik (`//`) tanpa risiko *floating-point precision drift*, serta dilindungi `CHECK` constraint `0..10000` (fee) dan `1..10000` (promo) di level PostgreSQL.

---

## ADR-003: Aturan Append-Only & Kolom Pemrosesan pada `payment_events`
- **Tanggal:** 2026-12-09
- **Status:** Disetujui
- **Konteks:** Berbeda dengan `wallet_ledger` dan `audit_logs` yang 100% ditulis sekali tanpa pernah disentuh lagi, `payment_events` menerima webhook mentah terlebih dahulu (**BR-13**: disimpan apa adanya termasuk bila signature tidak valid), lalu `PaymentService` menandai hasil dan waktu pemrosesannya.
- **Keputusan:**
  - `payment_events` melarang keras operasi `DELETE` melalui trigger PostgreSQL `trg_payment_events_append_only`.
  - Seluruh kolom bukti forensik asli (`id`, `attempt_id`, `provider`, `provider_event_id`, `event_type`, `amount`, `raw_payload`, `signature_valid`, `received_at`, `created_at`) bersifat **immutable** (ditolak trigger jika diubah).
  - Operasi `UPDATE` pada `payment_events` **hanya diizinkan** untuk mengisi/memperbarui dua kolom status pemrosesan internal: `processed_at` dan `processing_result`.

---

## ADR-004: Model Fee pada `payment_attempts`, Pelacakan Nominal Aktual, Finalitas Refund, dan Pemangkasan `ledger_ref_type`
- **Tanggal:** 2026-12-09
- **Status:** Disetujui
- **Konteks:** Review desain Fase 1 menemukan bahwa menyimpan `fee` pada tabel `orders` menimbulkan ambiguitas ketika customer mengganti metode pembayaran asinkron (misal dari VA ber-fee Rp4.000 ke QRIS ber-fee 0,7%) atau saat melakukan pembayaran terpisah (*split payment*) dengan beberapa attempt berbeda.
- **Keputusan:**
  1. **Fee Murni Milik `payment_attempts` (Hapus `orders.fee`):**
     - Kolom `orders.fee` dihapus. Constraint tagihan order menjadi `orders.total = subtotal - discount`.
     - Pada `payment_attempts`: `fee` menyimpan biaya metode attempt tersebut (`>= 0`), dan `amount` adalah **gross payable attempt** (`porsi pokok + fee`), dijaga oleh `CHECK (amount > fee)` sehingga porsi pokok `(amount - fee)` selalu `> 0`.
     - Sebuah order menjadi `PAID` apabila `SUM(amount - fee)` dari seluruh attempt berstatus `PAID` pada order tersebut sama dengan `orders.total`.
     - Untuk attempt `TOPUP`, saldo yang dikreditkan ke wallet saat `PAID` adalah porsi pokok `amount - fee` (**BR-18**).
  2. **Pelacakan Nominal Aktual (`paid_amount` & `payment_events.amount`):**
     - Ditambahkan `payment_attempts.paid_amount` (`BIGINT`, nullable, `CHECK >= 0`) dan `payment_events.amount` (`BIGINT`, nullable, `CHECK >= 0`) untuk mencatat nominal uang nyata yang diterima dari provider/webhook (mendukung skenario kurang bayar dan lebih bayar VA pada **BR-14**).
  3. **Finalitas `REFUND_REJECTED` & Full Unique `refunds.order_id`:**
     - Status order `REFUND_REJECTED` bersifat **final/terminal**: pengajuan refund baru pada order yang sudah `REFUND_REJECTED` (maupun `REFUNDED`) ditolak dengan `409 INVALID_STATE_TRANSITION` (sedangkan saat masih `REFUND_REQUESTED` ditolak dengan `409 REFUND_ALREADY_EXISTS`).
     - Di level DB, `refunds.order_id` dikunci dengan `UNIQUE (order_id)` penuh (`uq_refunds_order_id`), dilengkapi `CHECK` konsistensi kolom keputusan (`decided_by`/`decided_at` wajib null saat `REQUESTED` dan wajib terisi saat `APPROVED`/`REJECTED`, serta `decision_reason` wajib terisi saat `REJECTED`).
  4. **Pemangkasan `ledger_ref_type`:**
     - Nilai `ADMIN_ADJUSTMENT` dihapus dari `ledger_ref_type_enum` (hanya `PAYMENT_ATTEMPT`, `ORDER`, `REFUND`).
     - Seluruh pengkreditan saldo otomatis akibat selisih lebih bayar (**BR-14**), pembayaran masuk setelah expire (**BR-15**), maupun pengembalian dana split payment yang expire (**BR-20**) wajib menggunakan `wallet_ledger.type = 'ADJUSTMENT'` dengan `ref_type = 'PAYMENT_ATTEMPT'`.

---

## ADR-005: Penguatan Fondasi Fase 0 (Readiness Healthcheck, Pure ASGI Tracing, Fail-Fast Secrets, & UTC Container Lock)
- **Tanggal:** 2026-12-09
- **Status:** Disetujui
- **Keputusan:**
  1. `GET /health` melakukan query ringan `SELECT 1` ke PostgreSQL dan mengembalikan `200 {"status": "ok", "database": "ok"}` atau `503 SERVICE_UNAVAILABLE` bila koneksi DB terputus.
  2. `RequestIdMiddleware` diimplementasikan sebagai **Pure ASGI Middleware** dengan validasi `X-Request-Id` (`1..64` karakter aman `[A-Za-z0-9._:-]`; selain itu digenerate UUID v4 baru).
  3. Fallback HTTP status `409` di handler generik dipetakan ke `CONFLICT` (bukan `INVALID_STATE_TRANSITION`) dan `405` ke `METHOD_NOT_ALLOWED`, agar kode bisnis spesifik selalu dilempar eksplisit via `AppError`.
  4. `Settings` melakukan validasi *fail-fast* jika `APP_ENV` bukan `development`/`test` tetapi masih menggunakan secret placeholder `"change-me-..."` atau `JWT_SECRET` kurang dari 32 karakter.
  5. Container `postgres` dan `backend` dikunci eksplisit ke `TZ=UTC` (`PGTZ=UTC`), dan frontend Next.js dikunci ke versi LTS aman dengan `package-lock.json`.

---

## ADR-006: Detail Kontrak Keamanan Autentikasi, Lockout, Clock-Aware JWT, & Rotasi Refresh Token (Fase 2)
- **Tanggal:** 2026-12-09
- **Status:** Disetujui
- **Keputusan:**
  1. **Registrasi Atomik & Duplikasi Email:** `POST /auth/register` menormalisasi `email.strip().lower()`, mengunci role ke `CUSTOMER`, dan membuat `Wallet(balance=0)` dalam satu transaksi DB (`201 Created`). Duplikasi email mengembalikan `409 CONFLICT`.
  2. **Anti-Enumeration & Constant-Time Login:** Baik saat email tidak ditemukan maupun password salah, server selalu menjalankan verifikasi Argon2 (memakai dummy hash bila user tidak ada) dan mengembalikan `401 AUTH_INVALID_CREDENTIALS` dengan pesan identik `"Invalid email or password."`.
  3. **Lockout Deterministik (`BR-08`):** `POST /auth/login` mengunci baris `users` (`SELECT ... FOR UPDATE`). Jika `locked_until > clock.now()`, login langsung ditolak dengan `423 AUTH_LOCKED` (`details.locked_until` UTC ISO 8601) tanpa mengecek password. Jika masa kunci sebelumnya sudah lewat (`locked_until <= clock.now()`), status kunci dibersihkan dan hitungan gagal dimulai ulang dari `0` sebelum mengecek percobaan baru.
  4. **Refresh Token Rotation & Reuse Detection:** `POST /auth/refresh` mencabut token lama (`revoked_at = clock.now()`), menerbitkan token baru, dan mengisi `replaced_by_id`. Jika token yang sudah pernah dirotasi (`replaced_by_id IS NOT NULL`) dikirim ulang (*replay*), seluruh refresh token aktif milik user tersebut otomatis dicabut dan request ditolak dengan `401 UNAUTHORIZED`.
  5. **Clock-Aware JWT & Sesi:** Validasi `exp` pada JWT access token (15 menit), refresh token (7 hari), dan lockout (15 menit) semuanya dievaluasi terhadap `app/core/clock.py` sehingga dapat diuji deterministik tanpa `sleep()`.
  6. **Akun `SUSPENDED`, Audit Login Admin, & Ganti Password:** Akun `SUSPENDED` ditolak di login, refresh, dan `get_current_user` dengan `403 FORBIDDEN`. Login sukses `ADMIN` mencatat `ADMIN_LOGIN` di `audit_logs` (**BR-10**). `POST /auth/change-password` menolak `current_password` salah dengan `401 AUTH_INVALID_CREDENTIALS` dan mencabut seluruh refresh token aktif user setelah berhasil.

---

## ADR-007: Kontrak Katalog Produk, Determinisme Sort/Filter, Normalisasi SKU, & Seed Modular (Fase 3)
- **Tanggal:** 2026-12-09
- **Status:** Disetujui
- **Keputusan:**
  1. **Determinisme Sorting:** Setiap opsi `sort` pada `GET /products` wajib menyertakan *tie-breaker* `sku ASC` (`price_asc` -> `price ASC, sku ASC`; `price_desc` -> `price DESC, sku ASC`; `name` -> `lower(name) ASC, sku ASC`) agar hasil paginasi tidak pernah berubah urutan ketika beberapa produk memiliki harga yang sama.
  2. **Pencarian Aman & Validasi Filter:** Parameter `q` di-escape terhadap karakter wildcard SQL (`\`, `%`, `_`) sebelum pencarian substring case-insensitive pada `name` dan `sku`. Filter harga dengan `min_price < 0`, `max_price < 0`, atau `min_price > max_price`, serta `page < 1` atau `page_size` di luar `1..100` mengembalikan `422 VALIDATION_ERROR`. Saat `total == 0`, `total_pages = 0`.
  3. **Normalisasi SKU & Konflik:** SKU dinormalisasi menjadi uppercase `^[A-Z0-9_-]{2,64}$` agar bebas duplikasi kapitalisasi dan aman untuk selector `data-testid="catalog-row-<sku>"`. Duplikasi SKU pada `POST`/`PUT /admin/products` mengembalikan `409 CONFLICT`.
  4. **Visibilitas Role, Soft Delete, & Audit Log (`BR-10`):** `CUSTOMER` dan `CS` hanya dapat melihat produk `active = true` (`GET /products/{id}` pada produk nonaktif mengembalikan `404 NOT_FOUND`), sedangkan `ADMIN` melihat semua produk. `DELETE /admin/products/{id}` melakukan soft delete (`active = false`) dan mengembalikan `200 OK` dengan `ProductResponse` terbaru; `PUT /admin/products/{id}` mengizinkan pembaruan atribut termasuk re-aktivasi `active = true`. Seluruh mutasi Admin mencatat `PRODUCT_CREATE`, `PRODUCT_UPDATE`, dan `PRODUCT_DELETE` ke `audit_logs` dalam transaksi DB yang sama.
  5. **Seed Modular Idempoten:** Daftar 30 produk realistis (10 `DATA`, 10 `PULSA`, 10 `VOUCHER`) disimpan terpusat di `app/services/seed_service.py` dan dipanggil oleh `scripts/seed.py` (serta nantinya `/test/reset` pada Fase 10) dengan mekanisme upsert berdasarkan `sku`.

---

## ADR-008: Primitif Transaksional Wallet, Penguncian `SELECT ... FOR UPDATE`, Stub Top-Up Fase 4, & Guard `/test/*`
- **Tanggal:** 2026-12-09
- **Status:** Disetujui
- **Keputusan:**
  1. **Akses Role & Kepastian Baris Wallet:** Endpoint `/me/wallet`, `/me/ledger`, dan `/wallet/topup` khusus untuk `CUSTOMER` (`require_role(UserRole.CUSTOMER)`). Helper `ensure_user_wallet()` menggunakan `INSERT ... ON CONFLICT (user_id) DO NOTHING` sebelum `SELECT ... FOR UPDATE` agar wallet selalu tersedia tanpa *race condition*.
  2. **Batas Top-Up & Kode Error Spesifik:** Validasi batas top-up per transaksi (`Rp10.000 <= amount <= Rp10.000.000`) dan batas akumulasi harian UTC (`<= Rp20.000.000` berdasarkan `clock.now()`) diperiksa di bawah row lock `wallets` (`SELECT ... FOR UPDATE`), dan pelanggarannya mengembalikan `422 PAYMENT_AMOUNT_OUT_OF_RANGE` (`docs/SPEC.md` Bagian 1 & **BR-18**).
  3. **Stub Top-Up Instan & Idempotency:** Pada Fase 4, `POST /wallet/topup` membuat `PaymentAttempt` (`purpose = TOPUP`, `provider = FAKE`, `method_type = VA`, `channel = FAKE_INSTANT_TOPUP`, `fee = 0`, `amount = nominal`, `paid_amount = nominal`, `status = PAID`) dan baris `WalletLedger(type = TOPUP, ref_type = PAYMENT_ATTEMPT)` dalam satu transaksi DB. Header opsional `Idempotency-Key` didukung penuh (**BR-02**: key + nominal sama mengembalikan hasil idempoten tanpa kredit ganda; key sama + nominal beda mengembalikan `409 IDEMPOTENCY_CONFLICT`).
  4. **Determinisme Ledger & Invariant Check:** `GET /me/ledger` diurutkan `created_at DESC, id DESC`. Helper `assert_wallet_invariant(db, wallet_id)` dan endpoint `GET /test/invariants` memverifikasi `wallets.balance >= 0` dan `wallets.balance == COALESCE(SUM(wallet_ledger.amount), 0)`.
  5. **Guard Endpoint `/test/*`:** Dependency `require_test_access` menolak akses dengan **`404 NOT_FOUND`** (bukan `401`/`403`) apabila `APP_ENV == "production"` atau header `X-Test-Secret` tidak cocok (`secrets.compare_digest`).

---

## ADR-009: State Machine Order Terpusat, Dukungan Siklus `DRAFT` & Pemenuhan, Real-Time Expiry Guard, & Lock Ordering (Fase 5)
- **Tanggal:** 2026-12-09
- **Status:** Disetujui
- **Keputusan:**
  1. **Tabel Transisi Tunggal (`app/services/order_state.py`):** Seluruh 11 transisi valid beserta aktor yang diizinkan (`CUSTOMER`, `CS`, `ADMIN`, `SYSTEM`) didefinisikan secara deklaratif di `ORDER_TRANSITIONS`. Segala percobaan transisi di luar tabel (termasuk lompatan `PAID -> COMPLETED` saat normal) ditolak dengan `409 INVALID_STATE_TRANSITION`.
  2. **Dukungan Penuh Siklus `DRAFT` & Pemenuhan (`PROCESSING`/`COMPLETED`):**
     - `POST /orders` menerima `as_draft: bool = False` (default `False` langsung membuat `PENDING_PAYMENT` dengan `expires_at = clock.now() + 15 menit`; `as_draft = True` membuat `DRAFT` tanpa `expires_at`).
     - `POST /orders/{id}/submit` mentransisikan `DRAFT -> PENDING_PAYMENT` dan menetapkan `expires_at = clock.now() + 15 menit`.
     - `POST /orders/{id}/status` (khusus `CS` dan `ADMIN`, body `{status: "PROCESSING" | "COMPLETED"}`) memajukan pemenuhan order melalui `order_state.py` sehingga seluruh state machine dapat diuji end-to-end lewat API.
  3. **Pengabaian Harga Client & Agregasi Item:** `OrderItemInput` menerima field opsional `unit_price`/`price` dari client namun mengabaikannya 100% dan selalu memakai `Product.price` aktif dari DB. Item dengan `product_id` duplikat dalam satu request digabungkan kuantitasnya secara deterministik.
  4. **Aturan Pembuatan Atas Nama Customer (`customer_id`) & `BR-07`:** `CUSTOMER` yang mengirim `customer_id` ditolak `403 FORBIDDEN`. `CS`/`ADMIN` wajib menyertakan `customer_id` milik `CUSTOMER` berstatus `ACTIVE` (`422 VALIDATION_ERROR` bila kosong, `404 NOT_FOUND` bila tidak ditemukan/bukan customer). `CUSTOMER` yang mengakses (`GET`/`submit`/`pay`/`cancel`) order milik customer lain selalu menerima `404 NOT_FOUND` (**BR-07**).
  5. **Real-Time Expiry Guard & Urutan Lock Anti-Deadlock:**
     - Pada `POST /orders/{id}/pay`, baris `orders` dikunci lebih dulu (`SELECT ... FOR UPDATE`), diikuti `lock_user_wallet(order.user_id)` (`Order -> Wallet`).
     - Jika `order.status == PENDING_PAYMENT` tetapi `order.expires_at <= clock.now()`, status order langsung ditransisikan ke `EXPIRED` (di-commit) dan request ditolak dengan `409 INVALID_STATE_TRANSITION` tanpa memotong saldo, meskipun job `POST /test/run-expiry` belum sempat dipanggil.

---

## ADR-010: Urutan Validasi Promo, Batas Inklusif Masa Berlaku, Konsumsi Kuota Atomik Saat `PAID`, & Pelunasan `total = 0` (Fase 6)
- **Tanggal:** 2026-12-09
- **Status:** Disetujui
- **Keputusan:**
  1. **Urutan Validasi & Batas Inklusif (`BR-03`):** Evaluasi kelayakan promo selalu memeriksa secara berurutan:
     1. Tidak ditemukan atau `active = false` -> `404 NOT_FOUND`
     2. Di luar masa berlaku tertutup `[valid_from, valid_to]` (`clock.now() < valid_from` atau `clock.now() > valid_to`) -> `422 PROMO_EXPIRED`
     3. Kuota habis (`used >= quota`) -> `422 PROMO_QUOTA_EXHAUSTED`
     4. Subtotal kurang dari batas minimum (`order.subtotal < min_spend`) -> `422 PROMO_MIN_SPEND`
  2. **Siklus Kuota & Urutan Lock Anti-Deadlock:** `POST /orders/{id}/apply-promo` (dan pendamping `DELETE /orders/{id}/promo`) hanya boleh dijalankan pada status `DRAFT` atau `PENDING_PAYMENT` yang belum expired (`409 INVALID_STATE_TRANSITION` pada status lain) dan tidak mengubah `promos.used`. Saat `POST /orders/{id}/pay`, urutan penguncian baris dikunci menjadi **`1. Order (FOR UPDATE)` -> `2. Promo (FOR UPDATE, bila ada)` -> `3. Wallet (FOR UPDATE)`**, memvalidasi ulang kelayakan promo sebelum mendebit saldo, dan menaikkan `promos.used += 1` secara atomik.
  3. **Penanganan Diskon Penuh (`orders.total == 0`):** Jika promo (`10000 bps` atau `FIXED >= subtotal`) menghasilkan `orders.total == 0`, pembayaran pada `POST /orders/{id}/pay` tetap mengonsumsi kuota promo (`used += 1`) dan melunasi order menjadi `PAID` tanpa membuat baris `wallet_ledger` atau `payment_attempts` bernilai Rp0 (`OrderPayResponse.attempt_id = None`), sehingga seluruh constraint PostgreSQL (`amount > 0`, `ledger.amount <> 0`) dan invariant `balance == SUM(ledger)` tetap 100% murni.
  4. **Validasi Admin CRUD Promo & Seed Standar:** Kode promo dinormalisasi uppercase `^[A-Z0-9_-]{2,64}$` (`409 CONFLICT` bila duplikat). `PUT /admin/promos/{id}` menolak `quota < promo.used`, `valid_to <= valid_from`, `PERCENT` di luar `1..10000 bps`, dan pengisian `max_discount` pada tipe `FIXED` dengan `422 VALIDATION_ERROR`. Seluruh aksi CRUD mencatat `PROMO_CREATE`, `PROMO_UPDATE`, dan `PROMO_DELETE` di `audit_logs` (**BR-10**). `seed_service.py` menyertakan `seed_promos()` idempoten dengan 5 kondisi promo standar.

---

## ADR-011: Fake Payment Gateway Modes, Kewajiban `Idempotency-Key`, & Forensik HMAC Callback (Fase 7)
- **Tanggal:** 2026-12-09
- **Status:** Disetujui
- **Keputusan:**
  1. **Header `Idempotency-Key` Wajib & Deteksi Konflik (`BR-02`):** `POST /orders/{id}/pay` mewajibkan header `Idempotency-Key` (`1..128` karakter non-spasi; hilang/kosong -> `422 VALIDATION_ERROR`) dan menerima body JSON opsional `OrderPayRequest` (`{note?: str}`). Fingerprint kanonik `{"order_id": ..., "method": "WALLET", "note": ...}` disimpan di `payment_attempts.request_payload`. Key sama + fingerprint sama mengembalikan hasil attempt sebelumnya secara idempoten; key sama + fingerprint berbeda mengembalikan `409 IDEMPOTENCY_CONFLICT`.
  2. **Perilaku 4 Mode Fake Gateway (`POST /test/payment-mode`):**
     - `success` (default): Mendebit wallet, mengonsumsi kuota promo, melunasi attempt & order menjadi `PAID`, dan mencatat `payment_events` (`payment.paid`).
     - `fail`: Mencatat `payment_attempts` (`FAILED`, `response_payload={"gateway_mode": "fail", "retriable": true}`) dan `payment_events` (`payment.failed`); saldo & kuota promo utuh; order tetap `PENDING_PAYMENT`.
     - `timeout`: Mencatat `payment_attempts` (`FAILED`, `response_payload={"gateway_mode": "timeout", "retriable": true}`) dan `payment_events` (`payment.timeout`); saldo & kuota promo utuh; order tetap `PENDING_PAYMENT` dan aman dicoba ulang dengan `Idempotency-Key` baru.
     - `delayed-callback`: Melakukan pre-check saldo cukup (`409 INSUFFICIENT_BALANCE` bila kurang) tanpa memotong saldo atau kuota promo dulu, membatalkan attempt `PENDING` lama pada order tersebut (**BR-16**), lalu membuat `payment_attempts` (`PENDING`) + `payment_events` (`payment.pending`). Saldo & kuota promo baru dieksekusi secara atomik ketika callback `PAID` valid diterima.
  3. **Forensik HMAC Callback (`POST /payments/callback` — `BR-11`, `BR-12`, `BR-13`):**
     - Signature diverifikasi dengan `HMAC-SHA256(WEBHOOK_SECRET, raw_body_bytes)` pada header `X-Webhook-Signature` menggunakan `hmac.compare_digest`.
     - Jika signature tidak valid (**BR-13**), baris `payment_events` (`signature_valid = false`, `processing_result = "REJECTED_INVALID_SIGNATURE"`) **di-commit terlebih dahulu** sebelum melempar `401 WEBHOOK_SIGNATURE_INVALID`, sehingga bukti forensik tidak ikut ter-rollback.
     - Event dengan `(provider, provider_event_id)` yang sudah pernah diproses valid mengembalikan respons idempoten (`duplicate = true`) tanpa memproses ulang (**BR-11**).
     - Event baru untuk attempt yang sudah berada di status final (`PAID`, `FAILED`, `CANCELLED`, `EXPIRED`, `REFUNDED`) tetap dicatat di `payment_events` namun diabaikan (`IGNORED_TERMINAL_<STATUS>`, misal `IGNORED_TERMINAL_PAID`) agar status tidak pernah mundur atau memotong saldo dua kali (**BR-12**).
  4. **Batasan Scope Tahap A (Fase 7) vs Tahap C (`Fase 7B–7G`):**
     - Pada Tahap A (Fase 7), alur pembayaran hanya menggunakan metode `WALLET` (`fee = 0`). Karena mode `delayed-callback` pada `WALLET` tidak mendebit saldo saat attempt `PENDING`, callback terlambat setelah order `EXPIRED` mencatat `AuditLog(LATE_CALLBACK_ON_EXPIRED_ORDER)` tanpa mengkreditkan saldo `ADJUSTMENT`.
     - Kode error `PAYMENT_METHOD_INACTIVE` (`422`), `PAYMENT_ATTEMPT_NOT_PENDING` (`409`), serta mekanisme multi-metode (`BR-14` kurang/lebih bayar VA, pengkreditan `ADJUSTMENT` dana eksternal pasca-expire `BR-15`, `BR-17` `payment_method_config`, `BR-19` fee > 0, `BR-20` split payment, `BR-21` refund ke metode asal, dan `BR-22` laporan rekonsiliasi) dijadwalkan untuk **Tahap C (`Fase 7B–7G`)**.

---

## ADR-012: Penomoran Invoice Sekuensial Bulanan Concurrency-Safe, Jendela Refund Inklusif 7 Hari, Batas CS Approve vs Reject, & Rekonsiliasi Attempt (Fase 8)
- **Tanggal:** 2026-12-10
- **Status:** Disetujui
- **Keputusan:**
  1. **Invoice Otomatis di Seluruh Jalur `PAID` & Advisory Lock Bulanan (`NB-YYYYMM-000001`):**
     - `ensure_invoice_for_paid_order_in_tx()` dipanggil secara atomik dalam transaksi DB yang sama pada ketiga jalur pelunasan order (`success`, diskon penuh `orders.total == 0`, dan `delayed-callback PAID`).
     - Penomoran urut per bulan UTC (`NB-YYYYMM-XXXXXX` berdasarkan `clock.now()`) diserialisasi menggunakan transaction-scoped PostgreSQL advisory lock `pg_advisory_xact_lock(hashtext('nusabill:invoice_seq:' || yyyymm))`, sehingga bebas *race condition* tanpa menambah tabel di luar skema 14 tabel.
     - `GET /orders/{id}/invoice` merender HTML ramah cetak dengan `html.escape(..., quote=True)` pada seluruh field dinamis, header `X-Content-Type-Options: nosniff`, atribut `data-testid` deterministik, dan menegakkan isolasi `404 NOT_FOUND` (**BR-07** maupun order yang belum pernah `PAID`).
  2. **Jendela Waktu Refund 7 Hari Inklusif & Guard Order `Rp0` (`BR-05`):**
     - Batas pengajuan refund maksimal 7 hari sejak `paid_at` bersifat **inklusif** `[paid_at, paid_at + 7 hari]`: `clock.now() - paid_at <= 7 hari` (termasuk tepat `7 hari 0 detik`) diterima, sedangkan `> 7 hari` ditolak `422 REFUND_WINDOW_EXPIRED`.
     - Order `PAID`/`COMPLETED` dengan `orders.total == 0` (diskon promo 100%) ditolak bersih `422 VALIDATION_ERROR` agar selaras dengan constraint DB `ck_refunds_amount_positive`.
  3. **Batas Wewenang CS `Rp500.000` Khusus `APPROVE` & Segregation of Duties (`BR-06`, `BR-23`):**
     - `CS` yang meng-**approve** refund dengan `amount > Rp500.000` ditolak `403 REFUND_LIMIT_EXCEEDED` (`amount == Rp500.000` diizinkan; di atasnya hanya `ADMIN`).
     - `CS` tetap diizinkan me-**reject** refund dengan nominal berapa pun (termasuk `> Rp500.000`) selama menyertakan `reason` wajib dan memenuhi **BR-23** (`decided_by != requested_by`, pelanggaran mengembalikan `403 FORBIDDEN`).
  4. **Hierarki Penguncian Baris, Endpoint Detail Satuan, & Konsistensi Rekonsiliasi `payment_attempts` (`BR-07`, `BR-21`, `BR-22`):**
     - Keputusan `approve`/`reject` selalu mengunci baris dalam urutan global anti-deadlock: **`1. Order (FOR UPDATE)` -> `2. Refund (FOR UPDATE)` -> `3. Promo (FOR UPDATE, bila ada)` -> `4. Wallet (FOR UPDATE, saat approve)`**.
     - Selain `GET /refunds` berpaginasi, disediakan `GET /refunds/{id}` untuk pembacaan detail 1 refund dengan isolasi kepemilikan **BR-07** (`404 NOT_FOUND` bila diakses customer lain).
     - Saat refund ke `WALLET` disetujui, `payment_attempts.status` asli tetap `PAID` agar rekonsiliasi historis harian **BR-22** (`attempt PAID == ledger PURCHASE`) tetap utuh, sedangkan pengembalian dana tercatat pada `refunds (APPROVED)`, `wallet_ledger (type=REFUND, ref_type=REFUND)`, pengembalian kuota `promos.used -= 1`, dan `audit_logs` (`REFUND_APPROVE` / `REFUND_REJECT`).

---

## ADR-013: Perlindungan Self-Lockout Admin, Higiene Sesi Saat Suspend, Direktori Customer untuk CS, & Katalog Audit Log Append-Only (Fase 9)
- **Tanggal:** 2026-12-14
- **Status:** Disetujui
- **Keputusan:**
  1. **Perlindungan Self-Demotion & Self-Suspension Admin (`PATCH /admin/users/{id}`):**
     - Seluruh endpoint `/admin/*` dikunci eksklusif untuk `ADMIN` (`require_role(UserRole.ADMIN)`).
     - Seorang `ADMIN` yang memanggil `PATCH /admin/users/{self_id}` dengan `role != ADMIN` (*self-demotion*, `SPEC.md` Bagian 2) **maupun** `status != ACTIVE` (*self-suspension*) langsung ditolak dengan `403 FORBIDDEN` agar Admin tidak pernah mengunci dirinya sendiri dari sistem. Perubahan terhadap akun `ADMIN` lain tetap diizinkan.
  2. **Higiene Sesi Refresh Token & Invariant Wallet Saat Mutasi User:**
     - Saat akun user diubah menjadi `SUSPENDED`, seluruh `refresh_tokens` aktif milik user tersebut (`revoked_at IS NULL`) otomatis dicabut (`revoked_at = clock.now()`) dalam transaksi DB yang sama. Saat akun `SUSPENDED` diaktifkan kembali ke `ACTIVE`, counter `failed_login_count` dan `locked_until` dibersihkan.
     - Saat akun staf (`CS`/`ADMIN`) diubah menjadi `CUSTOMER`, `ensure_user_wallet(db, user.id)` dipanggil dalam transaksi yang sama agar setiap `CUSTOMER` selalu memiliki baris `wallets(balance=0)`.
  3. **Pemisahan Endpoint Pencarian Customer untuk `CS` (`GET /customers`):**
     - Untuk memenuhi hak `CS` di `SPEC.md` Bagian 2 (*"CS: mencari customer"*) dan kebutuhan halaman `/cs/customers` (Fase 12) tanpa membuka `/admin/users` kepada non-Admin, disediakan endpoint `GET /customers` (`require_role(UserRole.CS, UserRole.ADMIN)`) yang secara permanen memfilter `User.role == CUSTOMER` dengan dukungan pencarian `q` (`email` / `full_name`, wildcard SQL di-escape).
  4. **Idempotensi Audit `PATCH`, Filter Isolasi Paralel, & Pertahanan Berlapis `audit_logs` (`BR-10`):**
     - `AdminUserResponse` dan snapshot `USER_UPDATE` pada `audit_logs` tidak pernah menyertakan `password_hash`. Request *no-op* pada `PATCH /admin/users/{id}` (nilai `role`/`status` tidak berubah) mengembalikan `200 OK` secara idempoten tanpa menyisipkan baris `USER_UPDATE` duplikat ke `audit_logs`.
     - Selain filter wajib (`role`, `status` pada `GET /admin/users`; serta `actor_id`, `action`, `date_from`, `date_to` pada `GET /admin/audit-logs`), didukung pula filter opsional `q` pada `GET /admin/users` serta `entity_type` & `entity_id` pada `GET /admin/audit-logs` (memanfaatkan `ix_audit_logs_entity` untuk isolasi assertion test paralel).
     - `GET /admin/audit-logs` bersifat murni *read-only* (tanpa route `PUT`/`PATCH`/`DELETE`, urutan deterministik `created_at DESC, id DESC`), diperkuat trigger PostgreSQL `trg_audit_logs_immutable` yang menolak `UPDATE` dan `DELETE` di level database.

---

## ADR-014: Pencatatan Kode Fallback `INTERNAL_ERROR: 500` & Penyelarasan Redaksi Hak Reject CS di `docs/SPEC.md` (Audit Kepatuhan Fase 0–9)
- **Tanggal:** 2026-12-15
- **Status:** Disetujui
- **Konteks:** Audit Kepatuhan dan Penguncian Aturan terhadap Fase 0–9 menemukan bahwa: (1) handler fallback HTTP `500` di `app/core/errors.py:123` mengembalikan `INTERNAL_ERROR` yang belum tercantum di `docs/SPEC.md` Bagian 7, (2) redaksi `docs/SPEC.md` Bagian 2 baris 17 tentang hak `CS` melakukan `reject` refund tanpa batas nominal `Rp500.000` (selaras `BR-06`) memerlukan jejak ADR eksplisit sesuai Aturan Kerja #8, dan (3) detail nama helper serta payload di `ADR-008` dan `ADR-011` perlu diselaraskan dengan implementasi aktual.
- **Keputusan:**
  1. Menambahkan `INTERNAL_ERROR: 500` ke daftar kode error resmi di `docs/SPEC.md` Bagian 7 untuk merepresentasikan respons fallback exception tak terduga berformat `{code, message, details}`.
  2. Mengukuhkan penyelarasan redaksi `docs/SPEC.md` Bagian 2 baris 17 (*"approve refund sampai Rp500.000, serta reject refund"*) agar konsisten dengan `SPEC.md` Bagian 1 baris 11, `BR-06`, dan `ADR-012`.
  3. Menyelaraskan dokumentasi teknis pada `ADR-008` (`ensure_user_wallet()`) serta `ADR-011` (key `"method": "WALLET"` pada fingerprint idempotency, `response_payload={"gateway_mode": "timeout", "retriable": true}`, dan batasan scope Tahap A vs Tahap C `Fase 7B–7G`).
- **Dampak:** `docs/SPEC.md`, `docs/DECISIONS.md` (`ADR-001`..`ADR-014`), dan implementasi Fase 0–9 memiliki ketertelusuran 1-ke-1 tanpa mengubah perilaku runtime aplikasi yang sudah teruji.

---

## ADR-015: Kontrak Determinisme Endpoint `/test/*` (`TRUNCATE` Append-Only Aman, Invariant-Preserving Seed, & Operasi Jam Virtual Eksklusif — Fase 10)
- **Tanggal:** 2026-12-15
- **Status:** Disetujui
- **Konteks:** Fase 10 melengkapi seluruh 6 endpoint `/test/*` untuk pengujian otomatis deterministik (Playwright, API test, k6). Dibutuhkan kepastian perilaku terkait: (1) cara mengosongkan tabel ber-trigger *append-only* (`wallet_ledger`, `payment_events`, `audit_logs`) tanpa merusak trigger, (2) kredensial & saldo awal user baseline pada `/test/reset`, (3) integritas invariant finansial (`BR-01`, `BR-09`) pada data buatan `/test/seed`, dan (4) pemisahan semantik "geser" vs "atur" waktu pada `/test/clock`.
- **Keputusan:**
  1. **`POST /test/reset` (Reset Runtime + `TRUNCATE` Atomik + Baseline 3 User, 30 Produk, 5 Promo):**
     - Mereset state in-memory terlebih dahulu (`clock.reset()` ke offset `0` dan `payment_gateway_state.reset()` ke `success`) sebelum seeding waktu promo.
     - Mengosongkan ke-14 tabel bisnis menggunakan PostgreSQL `TRUNCATE TABLE ... RESTART IDENTITY CASCADE` di bawah `pg_advisory_xact_lock(hashtext('nusabill:test_reset'))` (tidak menyentuh `alembic_version` dan tidak mematikan trigger `BEFORE UPDATE OR DELETE ... FOR EACH ROW`).
     - Men-seed 3 akun dasar (`admin@nusabill.test`, `cs@nusabill.test`, `customer@nusabill.test`, password `Password123`, di mana `customer@nusabill.test` memiliki `Wallet(balance=0)` murni tanpa baris ledger/attempt), 30 produk katalog, dan 5 promo kondisi standar.
  2. **`POST /test/seed` (*Invariant-Preserving Custom Scenario Seeder*):**
     - Menerima blok `users`, `promos`, dan `orders` dalam satu transaksi DB atomik dengan dukungan referensi silang via `key`, `email`, atau `sku`.
     - Seluruh `initial_balance > 0` pada `CUSTOMER` dibuat lengkap dengan pasangan `PaymentAttempt(TOPUP, PAID)` + `WalletLedger(TOPUP)`.
     - Seluruh order berstatus `PAID` maupun pasca-bayar (`PROCESSING`, `COMPLETED`, `REFUND_REQUESTED`, `REFUNDED`, `REFUND_REJECTED`) dibuat lengkap dengan funding/debit ledger historis, `PaymentAttempt(PAID)` (bila `total > 0`), nomor urut `Invoice` (`NB-YYYYMM-XXXXXX`), dan baris `Refund` yang mematuhi `BR-23` (`decided_by != requested_by`), sehingga `GET /test/invariants` tetap hijau (`ok = true`).
  3. **`POST /test/clock` (Operasi Jam Virtual Eksklusif):**
     - Menerima **tepat salah satu** dari `offset_seconds` (mengatur offset absolut terhadap UTC nyata; `0` untuk reset) **atau** `advance_seconds` (menggeser offset saat ini secara relatif/kumulatif); mengirim keduanya sekaligus atau keduanya kosong ditolak `422 VALIDATION_ERROR`.
- **Dampak:** Suite otomasi QA dapat mereset state penuh dalam puluhan milidetik, melompat langsung ke skenario status order/refund mana pun dalam 1 panggilan HTTP tanpa melanggar `BR-09`, dan menguji waktu kedaluwarsa 15 menit maupun jendela refund 7 hari secara deterministik tanpa `sleep()`.

---

## ADR-016: Arsitektur Registry Dua Lapis Bug Injection (`Base Env` + `Runtime Override`) & Pelestarian Constraint Skema DB (Fase 11)
- **Tanggal:** 2026-12-15
- **Status:** Disetujui
- **Konteks:** Fase 11 menyisipkan 8 feature flag `BUG_*` (`BUG_DOUBLE_CHARGE`, `BUG_NEGATIVE_BALANCE`, `BUG_PROMO_EXPIRED_OK`, `BUG_IDOR_ORDER`, `BUG_CS_REFUND_LIMIT`, `BUG_WRONG_ROUNDING`, `BUG_SLOW_CATALOG`, `BUG_STATE_SKIP`) untuk menguji ketajaman suite otomasi QA (*mutation-proof*). Diperlukan kejelasan desain terkait: (1) interaksi `BUG_DOUBLE_CHARGE` dengan `uq_payment_attempts_user_idempotency_key` dan status `PAID`, (2) interaksi `BUG_NEGATIVE_BALANCE` dengan constraint PostgreSQL `ck_wallets_balance_non_negative` tanpa melemahkan skema DB saat flag `OFF`, (3) interaksi `POST /test/reset` dengan env `BUG_*` pada job CI `mutation-proof`, dan (4) kalibrasi beban `BUG_SLOW_CATALOG` pada data 30 produk agar terdeteksi deterministik oleh k6.
- **Keputusan:**
  1. **Registry Dua Lapis (`app/core/bug_flags.py`) & Hard-Off Production:**
     - `BugFlagRegistry` memisahkan nilai dasar environment container (`BUG_*`, default `false`) dari *runtime override* yang diatur melalui `POST /test/bugs` (dilengkapi `GET /test/bugs` untuk inspeksi state; keduanya dilindungi `require_test_access` -> `404` tanpa secret / di production).
     - Saat `APP_ENV == "production"`, seluruh `is_bug_enabled(...)` dipaksa mengembalikan `False` tanpa kecuali.
     - `POST /test/reset` memanggil `bug_flags.reset_runtime_overrides()` yang menghapus seluruh override runtime namun tetap mempertahankan nilai dasar environment container agar job CI `mutation-proof` berbasis `BUG_X=true` tidak terhapus oleh `beforeEach`.
  2. **Pelestarian Constraint Skema PostgreSQL pada `BUG_DOUBLE_CHARGE` & `BUG_NEGATIVE_BALANCE`:**
     - Tidak ada `CHECK` atau `UNIQUE` constraint PostgreSQL yang dihapus atau dilonggarkan.
     - Pada `BUG_DOUBLE_CHARGE`, retry `POST /orders/{id}/pay` dengan `Idempotency-Key` yang sama melewati short-circuit idempotency, mendebit ulang wallet pada order `PAID` (mode `success`), dan menyimpan suffix unik internal (`<key>#dup-<hex>`) di kolom `payment_attempts.idempotency_key` agar pemotongan ganda benar-benar terjadi (`200 OK`) tanpa ter-rollback oleh `uq_payment_attempts_user_idempotency_key`.
     - Pada `BUG_NEGATIVE_BALANCE`, `debit_wallet_in_tx` membaca `wallets` tanpa `SELECT ... FOR UPDATE`, melewatkan cek `wallet.balance < amount`, membuka *race window* 20ms (`time.sleep(0.02)`), mencatat debit penuh negatif di `wallet_ledger`, dan meng-clamp kolom `wallets.balance = max(0, unlocked_balance - amount)`. Dengan demikian constraint `ck_wallets_balance_non_negative` tetap utuh, sedangkan *overdraft* maupun *concurrent double-spend* lolos `200 OK` dengan `SUM(wallet_ledger.amount) < 0` dan langsung ditangkap oleh `GET /test/invariants`.
  3. **Kalibrasi Deterministik `BUG_SLOW_CATALOG`:**
     - `list_products` membungkus predikat `active` dan `category` ke ekspresi *non-sargable* (mematikan index `ix_products_category_active`) serta mengeksekusi loop N+1 query per baris halaman aktif disertai `pg_sleep(0.012)` (~`240–300ms` pada `page_size=20`) agar deterministik menembus threshold `p(95)` k6 tanpa memicu request timeout.
- **Dampak:** Seluruh 8 bug flag inti aktif tepat di satu titik berpenanda `# BUG_INJECTION`, skema 14 tabel PostgreSQL tetap murni 100% saat flag `OFF`, dan dokumen serah-terima bug tersedia di `docs/BUG_INJECTION.md`.

---

## ADR-017: Arsitektur Frontend Next.js BFF `httpOnly` Cookie, Matriks RBAC Halaman `403` Eksplisit, & Standar Testability UI (Fase 12)
- **Tanggal:** 2026-12-15
- **Status:** Disetujui
- **Konteks:** Fase 12 membangun antarmuka Next.js (App Router, TypeScript, Tailwind) untuk 3 role (`CUSTOMER`, `CS`, `ADMIN`) yang harus mudah diuji dengan Playwright TypeScript (`storageState`, locator `data-testid`, responsif `375px`, bebas animasi pengganggu). Dibutuhkan keputusan tegas mengenai: (1) mekanisme penyimpanan token (`httpOnly` cookie vs memori JS) agar aman dari XSS sekaligus tidak memicu *Refresh Token Reuse Detection* (`ADR-006`) saat Playwright memakai ulang `.auth/<role>.json`, (2) pemisahan perilaku akses anonim (`401`) vs role tidak berhak (`403`), serta (3) akses menu operasional CS oleh `ADMIN`.
- **Keputusan:**
  1. **Penyimpanan Token di Cookie `httpOnly` melalui Next.js BFF (`/api/session/*` & `/api/backend/[...path]`):**
     - Pasangan `access_token` dan `refresh_token` disimpan di cookie `httpOnly; SameSite=Lax; Path=/` (`nusabill_access_token` & `nusabill_refresh_token`) oleh Route Handler Next.js, tidak pernah diekspos ke `localStorage`.
     - Proxy `/api/backend/[...path]` meneruskan request ke FastAPI (`INTERNAL_API_URL` di Docker / `NEXT_PUBLIC_API_URL` di cloud), meneruskan header `Idempotency-Key` dan `X-Request-Id`, mendukung respons JSON maupun HTML (`GET /orders/{id}/invoice`), serta otomatis melakukan rotasi `/auth/refresh` tepat satu kali hanya ketika access token kedaluwarsa (`401`).
  2. **Matriks Navigasi RBAC, Resolusi Aman `?next=`, & Halaman `403` Eksplisit di Tempat:**
     - Pengguna anonim yang membuka halaman terproteksi secara langsung diarahkan ke `/login?next=<path>`, sedangkan klik tombol `Logout` selalu mengarahkan bersih ke `/login` tanpa membawa `?next=` dari sesi role sebelumnya.
     - Saat login berhasil, parameter `?next=<path>` divalidasi terhadap matriks hak role baru (`resolvePostLoginTarget`): hanya diikuti bila diizinkan untuk role tersebut, dan otomatis jatuh ke beranda default role (`/catalog`, `/cs/customers`, atau `/admin/products`) bila tidak sesuai role.
     - Pengguna yang **sudah login** dan membuka URL di luar hak role-nya secara langsung **tidak di-redirect**; `RoleGuard` merender komponen `ForbiddenView` (`data-testid="forbidden-page-view"`, kode `FORBIDDEN`) langsung pada URL tersebut.
     - Selaras `docs/SPEC.md` Bagian 2 (*"ADMIN: semua hak CS tanpa batas nominal refund"*), role `ADMIN` memiliki akses ke ke-4 halaman `/admin/*` sekaligus halaman operasional `/cs/*` dan detail `/orders/[id]` (namun tetap ditolak `403` pada halaman khusus `CUSTOMER` seperti `/wallet`, `/catalog`, `/orders`, `/refunds`).
  3. **Disiplin Testability UI (`375px`, Anti-Animasi, & Transparansi Error):**
     - Seluruh animasi/transisi CSS dinonaktifkan secara global (`globals.css` + `@media (prefers-reduced-motion: reduce)`), navbar menampilkan item role tanpa tersembunyi di lebar `375px`, setiap error API menampilkan `code` dan `message` di elemen `data-testid` terpisah, dan katalog lengkap selector didokumentasikan di `docs/UI_TESTIDS.md` serta `docs/UI_FLOWS.md`.
- **Dampak:** Frontend siap diuji manual maupun otomatis oleh Playwright TypeScript untuk ke-3 role tanpa perubahan dependensi `package.json` dan tanpa mengubah kontrak backend.

---

## ADR-018: Seed Data Demo Idempoten (`1/2/10/30/5/50`), Isolasi `APP_ENV=demo` vs `staging`, Kompatibilitas Pooler Supabase `:6543`, & Container Produksi Non-Root (Fase 13)
- **Tanggal:** 2026-12-16
- **Status:** Disetujui
- **Konteks:** Fase 13 menyiapkan data demo realistis (`scripts/seed.py`) serta konfigurasi deployment terpisah untuk lingkungan **Staging** (target E2E/CI) dan **Demo** (showcase publik) di atas Vercel (Next.js), Render/Railway (FastAPI container), dan Supabase PostgreSQL. Diperlukan keputusan teknis mengenai: (1) pemisahan `scripts/seed.py` dari `POST /test/reset`, (2) kompatibilitas driver `psycopg3` terhadap Supabase Transaction Pooler port `6543` vs migrasi Alembic di port `5432`, (3) penguncian `/test/*` dan CORS pada lingkungan demo/staging, serta (4) struktur Dockerfile produksi non-root.
- **Keputusan:**
  1. **Pemisahan `seed_demo_dataset()` (`scripts/seed.py`) dari `POST /test/reset`:**
     - `scripts/seed.py` menjalankan `seed_demo_dataset()` secara idempoten (berkunci `orders.idempotency_key = demo-seed-order-01..50` dan top-up berpasangan `PaymentAttempt` + `WalletLedger`) untuk membuat tepat **1 Admin, 2 CS, 10 Customer, 30 Produk, 5 Promo, dan 50 Order** merata di ke-10 `OrderStatus` dengan menjaga invariant `BR-09` (`invariants.ok = true`).
     - `POST /test/reset` tetap mempertahankan kontrak baseline minimal Fase 10 (`ADR-015`: 3 user, 30 produk, 5 promo, 0 order) agar test otomatis selalu mulai dari state bersih.
  2. **Kompatibilitas Supabase Port `6543` (Transaction Pooler) vs `5432` (Direct/Session):**
     - `app/core/database.py` (`build_engine_connect_args`) otomatis menonaktifkan *server-side prepared statement* `psycopg3` (`{"prepare_threshold": None}`) ketika `DATABASE_URL` menggunakan port `6543` (atau `DB_DISABLE_PREPARED_STATEMENTS=true`).
     - `alembic/env.py` menggunakan `Settings.migration_database_url` yang memprioritaskan `DIRECT_DATABASE_URL` (port `5432` session mode) agar operasi DDL dan lock migrasi aman.
  3. **Isolasi `APP_ENV=demo` vs `APP_ENV=staging` & Pengetatan CORS:**
     - Baik `APP_ENV=production` maupun `APP_ENV=demo` (`NON_TEST_HOOK_ENVS`) menonaktifkan seluruh endpoint `/test/*` (`404 NOT_FOUND`) dan memaksa seluruh `BUG_*` bernilai `False`, sementara `APP_ENV=staging` mengaktifkan `/test/*` dengan validasi *fail-fast* secret non-default.
     - `CORS_ORIGINS="*"` ditolak otomatis di luar `development`/`test`, dan `CORSMiddleware` di `app/main.py` dikunci ke daftar method serta header eksplisit.
  4. **Multi-Stage `backend/Dockerfile` (`dev` & Default `prod` Non-Root):**
     - `docker-compose.yml` lokal menunjuk `target: dev`, sedangkan stage akhir default `prod` memakai user non-root `appuser` (`UID 10001`), tanpa dev package, dilengkapi `HEALTHCHECK` ke `/health`, dan mendukung `$PORT` dinamis Render/Railway.
- **Dampak:** Aplikasi siap di-deploy ke Vercel + Render/Railway + Supabase dengan isolasi penuh antara Staging dan Demo, terdokumentasi di `docs/DEMO_ACCOUNTS.md` dan `docs/DEPLOYMENT.md`.
