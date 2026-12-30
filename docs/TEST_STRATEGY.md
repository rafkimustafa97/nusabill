# Strategi & Rencana Pengujian (TEST_STRATEGY) — NusaBill (Tahap B)

> **Status Dokumen:** Terkunci untuk Eksekusi Tahap B (`Profil Kalibrasi: 24/24 Opsi D — Exhaustive Zero-Gap, Sharpness 4.00/4.00`).
> **Manifes Kalibrasi:** `docs/tc-design-profile.json` & `docs/TC_DESIGN_ADVISOR.md` (`16/16 Mandatory` + `8/8 Optional` aktif, `0 Deferred`).
> **Versi Aplikasi Sasaran:** NusaBill `v0.1.0` (Tahap A Core Application: `49` endpoint FastAPI, `5` BFF routes Next.js 15, `16` halaman UI, `14` tabel PostgreSQL 16).

---

## 1. Tujuan & Ruang Lingkup Pengujian

### 1.1 Tujuan Pengujian
Membuktikan secara objektif dan terotomatisasi bahwa seluruh aturan bisnis finansial (`BR-01`..`BR-13`, `BR-18`, `BR-19`, `BR-23`), aturan implisit kode (`IMP-01`..`IMP-12`), kebutuhan fungsional (`FR-001`..`FR-032`), integritas buku besar append-only (`wallets.balance == SUM(wallet_ledger.amount)`), mesin status (`OrderStatus`, `PaymentAttemptStatus`, `RefundStatus`), keamanan akses lintas role (`CUSTOMER`, `CS`, `ADMIN`), serta ketahanan terhadap kondisi balapan (*concurrency*) dan pengulangan permintaan (*idempotency*) berjalan deterministik tanpa celah — dibuktikan dengan tingkat pembunuhan mutasi (**Mutation Score**) **`8/8` (`100%`)** terhadap seluruh flag `BUG_*` inti.

### 1.2 Dalam Ruang Lingkup (*In-Scope* — Seluruh `Q01`..`Q24` pada Tingkat Ketajaman `Opsi D`)
1. **Fondasi Kontrak & Immutabilitas DB (`Q01-D`):** Endpoint `/health` (`200`/`503`), `/version`, konsistensi amplop error `{code, message, details}` pada seluruh `23` kode error aktif, fuzzing kontrak OpenAPI (`Schemathesis`), dan pembuktian penolakan `UPDATE`/`DELETE` oleh ketiga trigger PostgreSQL append-only (`wallet_ledger`, `audit_logs`, `payment_events`).
2. **Autentikasi, Lockout `5x` (`BR-08`), Sesi JWT, & Keamanan Input (`Q02-D`, `Q03-D`):** 3-point BVA registrasi/login (`password 8..128` wajib huruf+angka, `full_name 1..120`), normalisasi email `strip().lower()`, anti-mass-assignment role, ketahanan Unicode/SQLi/XSS, pembeda `401 AUTH_INVALID_CREDENTIALS` vs `423 AUTH_LOCKED` (`15m`) vs `403 FORBIDDEN` (`SUSPENDED`), rotasi *single-use* & deteksi replay refresh token (`IMP-03`), *token-type confusion*, pencabutan multi-sesi saat ganti sandi, dan batas TTL `15m` / `7 hari` via `/test/clock`.
3. **Katalog Produk & CRUD Admin (`Q04-D`, `Q05-D`):** Kombinatorial *pairwise* parameter `GET /products` (`category × q × active × sort × page/page_size`) lintas 3 role, penyembunyian produk `active=false` bagi `CUSTOMER`/`CS` (`404` pada detail), CRUD `/admin/products` BVA `price (1..10^9)` & `validity_days (1..3650)`, siklus soft-delete/re-aktivasi, dan immutabilitas snapshot `order_items` lama (`BR-05`).
4. **Wallet, Ledger, Idempotensi Top-Up, & Konkurensi Saldo (`Q06-D`, `Q07-D`, `Q08-D`):** 3-point BVA nominal per transaksi (`Rp10.000..Rp10.000.000`) & batas akumulasi harian `Rp20.000.000` (`422 PAYMENT_AMOUNT_OUT_OF_RANGE`, `BR-18`) dengan bukti reset **hari kalender UTC (`00:00:00Z`)**, tipe `StrictInt`, idempotensi per-user termasuk konflik lintas-purpose (`topup` vs `order pay`) & balapan paralel key sama, serta burst konkurensi pembayaran paralel (`SELECT ... FOR UPDATE`, `BR-01`, `BR-09`) di API test maupun `k6 concurrency-pay`.
5. **Siklus Hidup Order, Matriks `10 x 10` State Machine, & Kedaluwarsa `15 Menit` (`Q09-D`, `Q10-D`, `Q11-D`):** Pengabaian `unit_price` klien & penggabungan `product_id` duplikat (`IMP-06`), mode `as_draft`, matriks `customer_id` (`IMP-07`), verifikasi **seluruh `100` sel (`11` sah + `89` terlarang)** pada `OrderStatus`, batas detik ke-`900` (`15 menit`, `BR-04`: real-time auto-expire maupun `POST /test/run-expiry`), pengguguran `payment_attempts` `PENDING`, dan batch sweep idempoten.
6. **Kalkulasi Promo `bps`, Decision Table Kelayakan (`BR-03`), & Balapan Kuota (`Q12-D`, `Q13-D`, `Q14-D`):** Vektor pembulatan `floor` pecahan Rupiah, plafon `max_discount`, penggantian promo pada `DRAFT`/`PENDING_PAYMENT`, siklus order gratis `orders.total == 0` (`IMP-09`: terbit invoice `Rp0` tanpa baris `payment_attempts`/`wallet_ledger`, refund ditolak `422`), BVA Admin promo (`1..10000 bps`, `quota >= used`), Decision Table `404` -> `422 PROMO_EXPIRED` -> `422 PROMO_QUOTA_EXHAUSTED` -> `422 PROMO_MIN_SPEND` + re-validasi saat `/pay`, pengembalian kuota `used -= 1` saat refund `APPROVED` (`IMP-10`), serta balapan paralel kuota terakhir & kehabisan kuota saat callback `delayed-callback`.
7. **Pembayaran Fake Gateway 4-Mode, Idempotensi Wajib (`BR-02`), Webhook HMAC Forensik (`BR-13`), & Invoice (`Q15-D`, `Q16-D`, `Q17-D`):** 4 cabang `Idempotency-Key` pada `/orders/{id}/pay` + auto-cancel attempt `PENDING` lama (`BR-16`) + balapan klik ganda, keempat mode gateway (`success`, `fail`, `timeout`, `delayed-callback`), bukti forensik `payment_events(signature_valid=false)` pada `401 WEBHOOK_SIGNATURE_INVALID` (`BR-13`), deduplikasi `provider_event_id` (`BR-11`), anti-mundur terminal (`BR-12`), late callback pada order `EXPIRED` (`BR-15`), balapan `Cancel vs Callback PAID`, serta penomoran `NB-YYYYMM-XXXXXX` (`pg_advisory_xact_lock`, XSS escaping, & BFF iframe).
8. **Pengajuan & Decision Table 4-Dimensi Refund (`Q18-D`, `Q19-D`):** 3-point BVA detik ke-`604.800` (`7 hari` inklusif -> lewat batas `422 REFUND_WINDOW_EXPIRED`, `BR-05`), pembeda `409 REFUND_ALREADY_EXISTS` (saat `REFUND_REQUESTED`) vs `409 INVALID_STATE_TRANSITION` (setelah `REFUNDED`/`REFUND_REJECTED` atau saat `PROCESSING`), balapan duplikat pengajuan (`uq_refunds_order_id`), matriks lengkap `Role × Plafon CS Rp500.000 (BR-06: approve terbatas, reject bebas) × Segregation of Duties BR-23 (CS maupun ADMIN)` + konsistensi `payment_attempts.status == PAID` (`BR-22`) + balapan *double-approve*.
9. **Full `AUTHZ_MATRIX`, Lockout `5x` (`423`), Admin User/Audit, E2E UI Lengkap, `k6` Full Suite, & `Mutation-Proof` (`Q02-D`, `Q20-D`..`Q24-D`):** Lockout brute-force `5x` gagal -> `423 AUTH_LOCKED` selama `15 menit` (`BR-08`), deteksi replay refresh token (`IMP-03`), matriks data-driven `49` endpoint × `5` profil pemanggil (`401` vs `403` vs anti-IDOR `404 BR-07`), *mid-session `SUSPENDED` sweep*, anti-self-lockout Admin (`ADR-013`), no-op patch & redaksi secret `audit_logs`, promosi role `CUSTOMER -> CS`, `24` skenario Playwright Browser (`forbidden-page-view`, regresi `LSN-005`, mobile, `axe-core`, masked visual), `5` skenario `k6` + eksperimen *before/after* `BUG_SLOW_CATALOG`, guard `APP_ENV=demo|production`, serta matriks pembunuh mutasi otomatis `8/8 BUG_*`.

### 1.3 Di Luar Ruang Lingkup (*Out-of-Scope* — Tahap C & Batasan Arsitektural `docs/KNOWN_LIMITATIONS.md`)
- **Fitur Pembayaran Multi-Metode Tahap C (`C1`..`C10`):** Pembayaran non-Wallet (`VA_BCA`, `VA_BNI`, `QRIS`, `EWALLET_GOPAY`, `EWALLET_OVO`, `CARD`), kalkulasi biaya layanan `fee > 0` (`BR-14`..`BR-17`), *split payment* (`BR-20`), refund asinkron ke metode eksternal (`REFUND_PENDING`/`REFUND_FAILED`, `BR-21`), laporan rekonsiliasi harian (`BR-22`), dan 2 kode error cadangan (`PAYMENT_METHOD_DISABLED`, `PAYMENT_AMOUNT_OUT_OF_RANGE`).
- **Integrasi Pihak Ketiga Eksternal Nyata:** Pengiriman email/SMS OTP, alur "Lupa Password" via email, atau koneksi ke payment gateway bank produksi.
- **Multi-Worker Distributed State pada `/test/*`:** Sesuai `ADR-006` & `ADR-015`, state `ClockService`, `FakeGatewayMode`, dan `BugFlagService` berada di memori proses sehingga lingkungan uji wajib berjalan dengan Uvicorn `--workers 1`.

### 1.4 Trade-Off Rekayasa dari Pilihan `24/24 Opsi D` & Mitigasinya
| Trade-Off Pilihan `All-D` | Risiko terhadap Proyek | Mitigasi Teknis yang Diterapkan |
|---|---|---|
| Volume tinggi (`~333` TC / vektor) | Duplikasi kode test & lambat jika ditulis satu per satu | Gunakan **Data-Driven / Table-Driven Parameterized Tests** untuk `AUTHZ_MATRIX`, `10x10 OrderStatus`, `bps` vektor, dan *pairwise* katalog. |
| `Q13-D` (2 syarat promo gagal sekaligus) | Terikat pada urutan `if` internal `promo_service.py` | Dokumentasikan urutan evaluasi eksplisit (`active -> valid_window -> quota -> min_subtotal`) dan beri prioritas `P2`. |
| `Q23-D` (Visual snapshot Katalog & Invoice) | Selisih font piksel antara Windows lokal vs Ubuntu CI | Gunakan masking elemen dinamis (`UUID`, tanggal, nomor `INV-`) dan jalankan baseline visual di environment Linux container CI (atau structural DOM/CSS snapshot). |
| `Q22-D` (`8x` mutant run) & `Q24-D` (`k6 soak 30m`) | Durasi CI PR membengkak bila dijalankan di setiap commit | Terapkan **Arsitektur Eksekusi 3-Tier CI Gate** (Bagian 5.3 di bawah). |

---

## 2. Penilaian Risiko & Prioritas (*Risk-Based Prioritization*)

Disusun dari analisis `docs/RISK_NOTES.md` (#1..#6) dan dikaitkan langsung ke kelompok Test Case:

| ID Risiko | Area & Skenario Kegagalan Bisnis | Dampak | Kemungkinan | Prioritas | Lapisan Uji Sasaran | Kelompok TC Mitigasi |
|---|---|---|---|---|---|---|
| `RSK-01` | **Ketidaksinkronan Saldo / Double-Spend Konkurensi:** `wallets.balance != SUM(wallet_ledger.amount)`, saldo negatif, atau dua pembayaran paralel meloloskan dua order dari satu saldo pas-pasan (`FOR UPDATE` hilang). | Critical | Medium | **`P0`** | `API` (Parallel Burst), `k6` (`concurrency-pay`), `Invariant` | `TC-WLT-024..033`, `TC-PERF-004` |
| `RSK-02` | **Double-Charge & Race Pembayaran Asinkron:** Pengulangan `Idempotency-Key` mendebit 2x, webhook tanpa HMAC valid diterima, atau callback `PAID` terlambat melunasi order yang sudah `CANCELLED`/`EXPIRED`. | Critical | Medium | **`P0`** | `API`, `Invariant` | `TC-PAY-001..025`, `TC-WLT-015..023` |
| `RSK-03` | **Kebocoran Data Lintas Pelanggan (IDOR) & Pelanggaran RBAC / SoD:** `CUSTOMER` membaca/mengubah order atau refund orang lain (`BR-07`), `CS` meng-approve refund `> Rp 500.000`, atau staf menyetujui refund buatannya sendiri (`BR-23`). | Critical | Medium | **`P0`** | `API` (Full `AUTHZ_MATRIX`), `E2E` (`403` & `404` UI) | `TC-RBAC-001..022`, `TC-RFD-015..029`, `TC-E2E-008..014` |
| `RSK-04` | **Korupsi Mesin Status (`OrderStatus` / `RefundStatus`):** Order melompati status wajib (mis. `PAID -> COMPLETED` tanpa `PROCESSING`), refund diajukan saat `PROCESSING`, atau refund di-approve dua kali (kredit ganda). | High | Medium | **`P0`** | `API` (`10x10` Matrix), `Unit`, `E2E` | `TC-ORD-017..041`, `TC-RFD-005..029` |
| `RSK-05` | **Kesalahan Aritmetika Diskon `bps`, Kuota Promo, & Order `total == 0`:** Pembulatan `ceil`/`round` alih-alih `floor`, bypass `min_subtotal`, `used_count > max_uses` saat balapan paralel, atau crash constraint DB `amount <> 0` pada order gratis `Rp 0`. | High | High | **`P1`** | `API` (Data-Driven + Parallel), `Unit` | `TC-PRM-001..038` |
| `RSK-06` | **Kesalahan *Off-by-One* pada 5 Batas Waktu Berbeda Operator (`<` vs `<=`):** Titik batas detik `lockout 15m / 900s` (`BR-08`), `order expiry 15m / 900s` (`BR-04`), `promo [valid_from, valid_to]` inklusif (`BR-03`), `refund 7d / 604.800s` inklusif (`BR-05`), dan reset top-up `00:00:00Z` UTC (`BR-18`). | High | High | **`P1`** | `API` (`/test/clock` presisi detik + re-auth JWT), `E2E` | `TC-AUT-010..014`, `TC-WLT-007..011`, `TC-ORD-042..052`, `TC-PRM-019..024`, `TC-RFD-001..004` |
| `RSK-07` | **Kebocoran Sesi JWT, Redirect Lintas-Role BFF (`LSN-005`), & Self-Lockout Admin:** Refresh token lama masih hidup setelah rotasi/ganti sandi/deaktivasi user, `ADMIN` mengunci dirinya sendiri, atau sisa `?next=/cs/*` menjebak `CUSTOMER` ke `403` saat ganti akun. | High | Medium | **`P1`** | `API`, `E2E` (Multi-role browser flow) | `TC-AUT-019..030`, `TC-ADM-001..012`, `TC-E2E-015..017` |
| `RSK-08` | **Kerusakan Snapshot Harga Historis & Integritas Faktur:** Perubahan harga/soft-delete produk mengubah `order_items` lama (`IMP-06`) atau nomor `NB-YYYYMM-XXXXXX` duplikat/tidak terbit saat `PAID`. | Medium | Low | **`P1`** | `API`, `E2E` | `TC-CAT-017..029`, `TC-INV-001..008`, `TC-E2E-001/023` |
| `RSK-09` | **Degradasi Latensi Katalog & Kegagalan Guard `APP_ENV=demo|production`:** Query katalog melambat drastis tanpa pemanfaatan indeks, atau endpoint `/test/*` & `BUG_*` tetap terbuka di staging/produksi (`ADR-018`). | Medium | Medium | **`P2`** | `k6` (`load`, `spike`, benchmark), `API`/`Unit` | `TC-PERF-001..005`, `TC-SYS-011..014` |
| `RSK-10` | **Regresi Aksesibilitas, Tata Letak Mobile, & Tampilan Cetak UI:** Pelanggaran kontras/label form WCAG (`axe-core`) atau kerusakan tabel katalog/invoice pada layar sempit. | Low | Medium | **`P3`** | `E2E` (`@axe-core/playwright`, mobile viewport, masked snapshot) | `TC-E2E-019..024` |

---

## 3. Piramida & Distribusi Lapisan Pengujian (`Target ~333 TC / Vektor Terdesain`)

| Lapisan | Volume Desain | Proporsi | Alat / Framework | Fokus Utama & Alasan Pemilihan Lapisan |
|---|---:|---:|---|---|
| **API, Concurrency & Contract Test** | `~260` TC *(termasuk vektor data-driven)* | `~78%` | Playwright `request` (TypeScript) + `Schemathesis` | Eksekusi milidetik tanpa overhead DOM; tempat paling tepat untuk BVA `Rp 1` / `1 detik`, Decision Table, matriks `10x10` state, `AUTHZ_MATRIX` `49` endpoint, balapan `Promise.all`, dan validasi `{code, message, details}`. |
| **Backend Unit & DB Defense Proof** | `~32` TC *(melengkapi `82` pytest Tahap A)* | `~10%` | `pytest` + SQLAlchemy | Menguji properti fungsi murni (`bps`, tabel transisi), guard konfigurasi `NON_TEST_HOOK_ENVS`, dan bukti penolakan trigger PostgreSQL append-only. |
| **E2E Browser UI Test** | `24` TC | `~7%` | Playwright Chromium + Mobile (`POM`, `storageState`, `axe-core`) | Fokus ketat pada integrasi browser -> BFF `httpOnly` cookie -> FastAPI, alur kritis lintas 3 role, halaman `403` eksplisit, regresi `LSN-005`, responsivitas mobile, aksesibilitas, dan cetak invoice HTML. |
| **Performance, Load & CI Mutation Meta** | `17` Skenario/Checks (`5` skrip `k6` + `12` meta/mutation gates) | `~5%` | `k6` + Runner `mutation-proof` | Mengukur `p95` latensi & throughput di bawah beban VU nyata, balapan `concurrency-pay` skala besar, eksperimen *before/after* `BUG_SLOW_CATALOG`, serta pembuktian otomatis `8/8 BUG_*` tertangkap. |

---

## 4. Lingkungan, Protokol Isolasi Data, & Determinisme

1. **Topologi Standar:** Docker Compose (`nusabill-postgres` `:5432`, `nusabill-backend` `:8000` dengan `--workers 1`, `nusabill-frontend` `:3000`).
2. **Protokol Isolasi State & Waktu (Anti-Flaky Rule):**
   - `POST /test/reset` (`seed_catalog: true`) dijalankan pada `globalSetup` untuk membangun baseline bersih (`admin@nusabill.local`, `cs@nusabill.local`, `customer@nusabill.local`, `30` produk, `5` promo).
   - Setiap file/skenario yang memodifikasi saldo, kuota promo terbatas, atau status user membuat akun/promo terisolasi melalui `POST /test/seed` dengan identifier unik (`cust.<tc_id>@nusabill.test`) agar test yang tidak menyentuh jam global aman berjalan cepat.
   - Test yang memanipulasi state global proses (`POST /test/clock`, `POST /test/payment-mode`, `POST /test/bugs`) **dikelompokkan dalam serial worker (`test.describe.configure({ mode: 'serial' })`)** dan **wajib** mereset `clock -> real`, `payment-mode -> SUCCESS`, serta `bugs -> all false` pada blok `finally` / `afterEach`.
   - Tidak diperbolehkan memakai `page.waitForTimeout()` di Playwright; gunakan *web-first assertions* dan `expect.poll()`.
3. **Protokol Asersi Konkurensi (`Set-Count & Financial Invariant`):**
   - Untuk tembakan paralel `N` request, asersi memeriksa distribusi kode HTTP (mis. `200` tepat `K` kali, `409` tepat `N-K` kali, `500` tepat `0` kali), diikuti pemeriksaan `wallets.balance == SUM(wallet_ledger.amount)` dan `GET /test/invariants` (`ok: true`).

---

## 5. Kriteria Masuk, Kriteria Keluar, & Arsitektur 3-Tier CI Gate

### 5.1 Entry Criteria
- [x] Seluruh kode Tahap A (`Fase 0`..`Fase 13`) selesai dan `82` unit/integration `pytest` + `4` `node:test` lulus hijau.
- [x] `11` dokumen spesifikasi Fase 14 tersedia dan teraudit terhadap kode aktual.
- [x] `/health` -> `200`, `/test/reset` & `/test/invariants` -> `ok: true` dengan `X-Test-Secret` valid.

### 5.2 Exit Criteria & Quality Gates
- [ ] `100%` aturan bisnis aktif Tahap A (`BR-01..13`, `BR-15..16`, `BR-18..19`, `BR-21..23`, `IMP-01..12`) dan kebutuhan fungsional (`FR-001..032`) terpetakan di `docs/RTM.md` dan hijau saat semua `BUG_* = false`.
- [ ] `GET /test/invariants` mengembalikan `ok: true` (`0` pelanggaran invarian `wallets.balance >= 0` & `wallets.balance == SUM(wallet_ledger.amount)`) setelah seluruh suite API, E2E, dan `k6` selesai.
- [ ] **Mutation Kill Score = `8 / 8` (`100%`)**: Setiap flag resmi di `docs/BUG_INJECTION.md` (`BUG_DOUBLE_CHARGE`, `BUG_NEGATIVE_BALANCE`, `BUG_PROMO_EXPIRED_OK`, `BUG_IDOR_ORDER`, `BUG_CS_REFUND_LIMIT`, `BUG_WRONG_ROUNDING`, `BUG_SLOW_CATALOG`, `BUG_STATE_SKIP`) menggagalkan minimal 1 test otomatis saat diaktifkan tunggal.

### 5.3 Arsitektur 3-Tier CI Execution Gate (Mitigasi Biaya `All-D`)
1. **Tier 1 — Pull Request Gate (`pr.yml`, target `< 3,5 menit`):** Lint/Typecheck (`ruff`, `tsc`), `pytest`, seluruh Playwright API Test Suite (`Q01..Q21`), Schemathesis quick check, Playwright E2E `@smoke` (`6` alur inti 3 role), dan `k6 smoke` (`1 VU, 30s`).
2. **Tier 2 — Main Branch Gate (`main.yml`, target `< 8 menit`):** Seluruh Tier 1 + Playwright E2E penuh (`24` TC: `@regression`, `@rbac`, `@mobile`, `@a11y`, `@visual`) + Job **`mutation-proof`** (menjalankan API + k6 smoke terfokus terhadap masing-masing `8` flag `BUG_*` dan menghasilkan laporan matriks pembunuh mutasi).
3. **Tier 3 — Nightly & Performance Benchmark (`nightly.yml` / manual trigger):** `k6 load`, `spike`, `stress`, `soak`, `concurrency-pay` skala penuh, serta pembangkitan metrik perbandingan *before/after* `BUG_SLOW_CATALOG` untuk `docs/PERFORMANCE.md`.
