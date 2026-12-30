# Katalog Keputusan Strategi Desain Test Case (TC_DESIGN_ADVISOR) — NusaBill (Tahap B)

> **Peran Dokumen:** Sumber kebenaran (*anti-hallucination anchor*) untuk **24 Titik Keputusan Desain Test Case** yang diurutkan per fase pembangunan NusaBill (**Fase 0 s/d Fase 13**), terverifikasi selaras dengan [`docs/SPEC.md`](./SPEC.md) dan `11` dokumen serah-terima Fase 14.
> **Prinsip Utama:** Tidak ada pilihan `A`, `B`, `C`, atau `D` yang "salah". Setiap pilihan adalah strategi QA yang sah dengan *trade-off* berbeda antara **kecepatan & biaya pemeliharaan** vs **ketajaman deteksi celah batas/konkurensi/keamanan**.
> **Klasifikasi:** **16 Pertanyaan `MANDATORY`** + **8 Pertanyaan `OPTIONAL`**.

---

## Daftar 24 Pertanyaan Strategi Desain TC per Fase

### Q01 — Kontrak Amplop Error Global, `X-Request-Id`, & Immutabilitas Tabel Append-Only
- **Fase Asal:** Fase 0–1 (Fondasi & Skema Database 14 Tabel)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/SPEC.md` §7, `docs/DECISIONS.md` (`ADR-002`, `ADR-005`, `ADR-014`), `docs/ERROR_CODES.md`, `docs/DATA_DICTIONARY.md` §1
- **Pertanyaan:** Seberapa dalam kita memverifikasi keseragaman kontrak respons `{code, message, details}`, header `X-Request-Id`, endpoint sistem (`/health`, `/version`), dan perlindungan append-only (`wallet_ledger`, `audit_logs`, `payment_events`)?
- **Pilihan Strategi:**
  - **Opsi A — Smoke Contract Ringkas** (`Ketajaman: 1/4` | `~3 TC` | `Layer: API`): Cek `GET /health` (`200`), `GET /version` (`200`), dan bentuk dasar `{code, message, details}` + `X-Request-Id` pada 1 sampel error `404` & `422`.
    - *Kelebihan:* Sangat cepat, zero maintenance.
    - *Kekurangan / Blind Spot:* Tidak memvalidasi konsistensi isi `details` lintas `21` kode error aktif maupun ketahanan trigger append-only PostgreSQL.
  - **Opsi B — Standar Kontrak per Kelas HTTP** (`Ketajaman: 2/4` | `~6 TC` | `Layer: API`): Verifikasi `/health`, `/version`, propagasi/regenerasi `X-Request-Id`, serta skema wajib `{code, message, details}` pada perwakilan `401`, `403`, `404`, `405`, `409`, `422`, dan `423`.
    - *Kelebihan:* Menjamin konsistensi parser error di klien/BFF dengan jumlah TC hemat.
    - *Kekurangan / Blind Spot:* Belum memvalidasi field spesifik di dalam `details` (mis. `locked_until` pada `423 AUTH_LOCKED`).
  - **Opsi C — Reusable Schema Validator + Invariant Check** (`Ketajaman: 3/4` | `~9 TC` | `Layer: API + Unit`): Pasang helper validator skema amplop error & `X-Request-Id` otomatis pada *setiap* TC negatif di seluruh suite, uji struktur `details` tiap `ErrorCode`, serta verifikasi `GET /test/invariants` hijau (`BR-09`).
    - *Kelebihan:* Menangkap regresi kontrak error di semua endpoint tanpa duplikasi kode test.
    - *Kekurangan / Blind Spot:* Perubahan struktur `details` membutuhkan pembaruan helper validator.
  - **Opsi D — Contract Strict + OpenAPI Fuzzing & DB Trigger Proof** (`Ketajaman: 4/4` | `~14 TC` | `Layer: API + Unit + Schemathesis`): Seluruh cakupan Opsi C ditambah uji kontrak/fuzzing OpenAPI (`Schemathesis`) dan bukti langsung bahwa `UPDATE`/`DELETE` pada `wallet_ledger` & `audit_logs` ditolak trigger DB (`ERRCODE 55000`), sementara `payment_events` mengunci seluruh kolom bukti forensik kecuali `processed_at`/`processing_result` (`IMP-12`).
    - *Kelebihan:* Pembuktian pertahanan berlapis (*defense-in-depth*) paling meyakinkan untuk portofolio SDET.
    - *Kekurangan / Blind Spot:* Membutuhkan setup runner Schemathesis dan test integrasi DB.

---

### Q02 — Registrasi, Kebijakan Password, Normalisasi Email, & Lockout Login `5x` (`423 AUTH_LOCKED`)
- **Fase Asal:** Fase 2 (Autentikasi & Brute-Force Protection)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/AUTH_RULES.md`, `docs/SRS_RINGKAS.md` (`FR-004`, `FR-005`), `docs/BUSINESS_RULES.md` (`BR-08`, `IMP-01`, `IMP-02`), `docs/DATA_DICTIONARY.md` §2.1 & §3
- **Pertanyaan:** Bagaimana pendekatan BVA & Equivalence Partitioning untuk `POST /auth/register` dan `POST /auth/login` (termasuk aturan `5` kali gagal berturut-turut mengunci akun `15 menit` sesuai `BR-08`)?
- **Pilihan Strategi:**
  - **Opsi A — Happy Path & Kredensial Salah Dasar** (`Ketajaman: 1/4` | `~4 TC` | `Layer: API`): Register sukses -> otomatis `CUSTOMER` (`ACTIVE`) + wallet `Rp0`, email duplikat (`409 CONFLICT`), login sukses (`200`), password salah (`401 AUTH_INVALID_CREDENTIALS`).
    - *Kelebihan:* Cepat mencakup alur dasar.
    - *Kekurangan / Blind Spot:* Melewatkan lockout brute-force `5x` (`423 AUTH_LOCKED`), kebijakan wajib huruf+angka password (`IMP-01`), dan akun `SUSPENDED`.
  - **Opsi B — EP Standar + Lockout `5x` + Akun `SUSPENDED`** (`Ketajaman: 2/4` | `~8 TC` | `Layer: API`): Opsi A ditambah gagal login `5x` -> `423 AUTH_LOCKED` (percobaan ke-6 dengan password benar tetap `423`), akun `SUSPENDED` -> `403 FORBIDDEN`, serta password tanpa angka/huruf atau `< 8` char -> `422 VALIDATION_ERROR`.
    - *Kelebihan:* Menutup `BR-08` dan pembeda `401` vs `423` vs `403`.
    - *Kekurangan / Blind Spot:* Belum menguji pembukaan kunci tepat di detik ke-`900` (`15 menit`) via `/test/clock`, reset counter saat login ke-4 berhasil, dan batas atas panjang string.
  - **Opsi C — 3-Point BVA Lockout `15m` (`899s` vs `900s`) + Normalisasi Email & Anti-Mass-Assignment** (`Ketajaman: 3/4` | `~13 TC` | `Layer: API`): Uji gagal `4x` (`401`) lalu login ke-5 benar -> `200` & reset counter `0`; gagal `5x` -> `423`, geser `/test/clock` `+899s` masih `423`, tepat `+900s` (`15 menit`) login benar -> `200`; BVA password (`7, 8, 128, 129` char, huruf saja, angka saja), normalisasi email case-insensitive (`409 CONFLICT`), dan anti-mass-assignment `role: "ADMIN"` saat register.
    - *Kelebihan:* Sangat tajam pada BVA hitungan gagal (`4` vs `5`), batas detik `899s` vs `900s`, dan keamanan input.
    - *Kekurangan / Blind Spot:* Membutuhkan manajemen `/test/clock` yang bersih.
  - **Opsi D — Exhaustive Auth Matrix + Unicode/Injection Payloads + `ADMIN_LOGIN` Audit** (`Ketajaman: 4/4` | `~18 TC` | `Layer: API`): Seluruh Opsi C ditambah verifikasi pesan identik anti-enumerasi email (`IMP-02`), payload Unicode/SQLi/XSS pada nama & email, BVA `full_name` (`""`, `"   "`, `1`, `120`, `121` char), serta bukti login `ADMIN` menulis `ADMIN_LOGIN` di `audit_logs` (`BR-10`).
    - *Kelebihan:* Cakupan fungsional, keamanan, dan jejak audit autentikasi tuntas menyeluruh.
    - *Kekurangan / Blind Spot:* Menambah kasus validasi input negatif ekstra.

---

### Q03 — Rotasi Refresh Token, Deteksi Replay (`IMP-03`), & Pencabutan Sesi Ganti Sandi
- **Fase Asal:** Fase 2 (Manajemen Sesi JWT)
- **Klasifikasi:** `OPTIONAL`
- **Acuan Dokumen:** `docs/AUTH_RULES.md`, `docs/SRS_RINGKAS.md` (`FR-006`..`FR-009`), `docs/BUSINESS_RULES.md` (`IMP-03`, `IMP-04`), `docs/TEST_HOOKS.md` §3.C
- **Pertanyaan:** Seberapa jauh kita menguji siklus hidup token pada `/auth/refresh`, `/auth/logout`, `/auth/change-password`, deteksi pencurian token (*replay detection*), dan kedaluwarsa `15m` / `7d` terhadap `ClockService`?
- **Pilihan Strategi:**
  - **Opsi A — Refresh & Logout Dasar** (`Ketajaman: 1/4` | `~3 TC` | `Layer: API`): Refresh valid (`200`), logout (`200`), dan ganti password sukses (`200`).
    - *Kelebihan:* Ringkas.
    - *Kekurangan / Blind Spot:* Tidak membuktikan deteksi replay (`replaced_by_id != null`) yang mencabut seluruh sesi user (`IMP-03`).
  - **Opsi B — Single-Use Rotation, Logout Idempoten, & Wrong Current Password** (`Ketajaman: 2/4` | `~6 TC` | `Layer: API`): Pakai refresh token lama setelah rotasi -> `401 UNAUTHORIZED`, logout 2x tetap `200`, dan `change-password` dengan `current_password` salah -> `401 AUTH_INVALID_CREDENTIALS`.
    - *Kelebihan:* Menutup alur dasar keamanan sesi.
    - *Kekurangan / Blind Spot:* Belum membuktikan bahwa replay token lama mematikan **token hasil rotasi terbarunya juga** (*family/all-session revocation* `IMP-03`).
  - **Opsi C — Replay Compromise Kill-Switch (`IMP-03`) + Multi-Session Revocation & Token-Type Confusion** (`Ketajaman: 3/4` | `~9 TC` | `Layer: API`): Buktikan saat `RT_1` dirotasi menjadi `RT_2`, lalu penyerang mengirim ulang `RT_1` (`401`), maka **`RT_2` milik korban ikut otomatis dicabut (`401`)** (`IMP-03`)! Uji pula `change-password` mencabut seluruh sesi multi-perangkat (`IMP-04`), pemakaian `refresh_token` sebagai Bearer header (`401`), dan refresh oleh akun `SUSPENDED` (`403 FORBIDDEN`).
    - *Kelebihan:* Membuktikan fitur keamanan sesi tingkat lanjut `ADR-006`.
    - *Kekurangan / Blind Spot:* Urutan pemakaian `RT_1` dan `RT_2` harus disusun rapi.
  - **Opsi D — Full Lifecycle + Virtual Clock `15m` Access & `7d` Refresh Expiry Boundaries** (`Ketajaman: 4/4` | `~12 TC` | `Layer: API`): Seluruh Opsi C ditambah BVA detik via `/test/clock` untuk TTL Access Token (`899s` -> `200` vs `900s` -> `401`) dan TTL Refresh Token (`7 hari - 1s` -> `200` vs tepat `7 hari` -> `401`), serta penolakan token dengan `iat` di masa depan saat jam dimundurkan.
    - *Kelebihan:* Menuntaskan seluruh interaksi kriptografis JWT terhadap `ClockService`.
    - *Kekurangan / Blind Spot:* Wajib mereset `offset_seconds = 0` di akhir setiap skenario.

---

### Q04 — Katalog Produk: Visibilitas `active=false` Lintas Role, Filter Harga/Kategori, Sort, & Paginasi
- **Fase Asal:** Fase 3 (Katalog Produk)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/CATALOG_RULES.md`, `docs/SRS_RINGKAS.md` (`FR-010`, `FR-011`), `docs/API_CATALOG.md` §3, `docs/AUTHZ_MATRIX.md` §2.2
- **Pertanyaan:** Bagaimana cakupan pengujian `GET /products` (`q`, `category`, `min_price`, `max_price`, `sort`, `page`, `page_size`) dan `GET /products/{product_id}`?
- **Pilihan Strategi:**
  - **Opsi A — Baca Katalog & Detail Dasar** (`Ketajaman: 1/4` | `~3 TC` | `Layer: API`): List produk `CUSTOMER` (`200`), filter `category=DATA`, detail valid (`200`) & UUID tidak ada (`404`).
    - *Kelebihan:* Cepat.
    - *Kekurangan / Blind Spot:* Tidak menguji kebocoran produk `active=false` maupun validasi `min_price > max_price`.
  - **Opsi B — Visibilitas Nonaktif Lintas Role + Filter & Sort Utama** (`Ketajaman: 2/4` | `~7 TC` | `Layer: API`): Produk `active=false` tersembunyi dari list dan mengembalikan `404 NOT_FOUND` pada detail bagi `CUSTOMER` & `CS`, namun `200` bagi `ADMIN`; uji filter `category` dan `sort` (`name`, `price_asc`, `price_desc`).
    - *Kelebihan:* Menutup aturan RBAC visibilitas produk.
    - *Kekurangan / Blind Spot:* BVA `min_price`/`max_price` dan `page_size` belum diuji.
  - **Opsi C — Visibilitas Role + BVA Rentang Harga & Paginasi + Deterministic Tie-Breaker** (`Ketajaman: 3/4` | `~11 TC` | `Layer: API`): Seluruh Opsi B ditambah `min_price == max_price` (tepat 1 harga), `min_price > max_price` (`422 VALIDATION_ERROR`), harga negatif (`422`), pencarian `q` case-insensitive, BVA `page_size` (`0` -> `422`, `1`, `20` default, `100`, `101` -> `422`), `total_pages = 0` saat hasil kosong, dan *tie-breaker* urutan `sku ASC`.
    - *Kelebihan:* Menjamin kontrak query katalog kokoh di semua batas parameter.
    - *Kekurangan / Blind Spot:* Kombinasi simultan seluruh parameter belum diuji lintas ketiga role.
  - **Opsi D — Pairwise Query Combinatorics (`category × q × min/max_price × sort × page`) Lintas 3 Role** (`Ketajaman: 4/4` | `~16 TC` | `Layer: API`): Seluruh Opsi C ditambah matriks *pairwise* kombinasi filter aktif bersama-sama untuk `CUSTOMER`, `CS`, dan `ADMIN`.
    - *Kelebihan:* Membuktikan komposisi klausa `WHERE` + `ORDER BY` + `LIMIT/OFFSET` SQLAlchemy bebas bug interaksi filter.
    - *Kekurangan / Blind Spot:* Tambahan 5 vektor query read-only.

---

### Q05 — CRUD Produk Admin: BVA Skema, Konflik SKU, Soft-Delete, & Immutabilitas Order Lama
- **Fase Asal:** Fase 3 (Manajemen Katalog Admin)
- **Klasifikasi:** `OPTIONAL`
- **Acuan Dokumen:** `docs/CATALOG_RULES.md`, `docs/SRS_RINGKAS.md` (`FR-012`), `docs/API_CATALOG.md` §3, `docs/DATA_DICTIONARY.md` §2.5
- **Pertanyaan:** Seberapa rinci pengujian `POST /admin/products`, `PUT /admin/products/{id}`, dan `DELETE /admin/products/{id}`?
- **Pilihan Strategi:**
  - **Opsi A — Siklus CRUD Dasar** (`Ketajaman: 1/4` | `~3 TC` | `Layer: API`): Create (`201`), update harga (`200`), dan soft-delete (`200`, `active: false`).
    - *Kelebihan:* Ringkas.
    - *Kekurangan / Blind Spot:* Tidak menguji konflik SKU (`409 CONFLICT`) maupun dampak produk nonaktif saat dipesan.
  - **Opsi B — CRUD + Duplikasi SKU & Penolakan Pemesanan Produk Nonaktif** (`Ketajaman: 2/4` | `~6 TC` | `Layer: API`): Opsi A ditambah SKU kembar saat create/update (`409 CONFLICT`), dan pemesanan produk `active=false` lewat `POST /orders` ditolak `404 NOT_FOUND`.
    - *Kelebihan:* Menghubungkan manajemen produk dengan aturan pembuatan order.
    - *Kekurangan / Blind Spot:* BVA pola regex SKU (`^[A-Z0-9_-]{2,64}$`), `price <= 0`, dan `validity_days <= 0` belum diuji.
  - **Opsi C — CRUD + 3-Point BVA Skema & Immutabilitas `unit_price` Order Lama** (`Ketajaman: 3/4` | `~10 TC` | `Layer: API`): Seluruh Opsi B ditambah BVA `sku` (`1` char -> `422`, `2` char, `64` char, `65` char -> `422`, spasi/simbol ilegal -> `422`, normalisasi lowercase->UPPERCASE), `price` (`0` -> `422`, `1`), `validity_days` (`0` -> `422`, `1`), serta bukti bahwa mengubah harga produk di Admin **tidak mengubah** `unit_price` pada `order_items` order yang sudah ada.
    - *Kelebihan:* Membuktikan integritas snapshot harga historis dan seluruh batasan input produk.
    - *Kekurangan / Blind Spot:* Belum memverifikasi entri `audit_logs` dan re-aktivasi produk.
  - **Opsi D — Full Schema, Audit Trail Verification & Re-Activation Cycle** (`Ketajaman: 4/4` | `~13 TC` | `Layer: API`): Seluruh Opsi C ditambah siklus aktifkan kembali produk (`PUT` dengan `active: true` -> kembali muncul bagi `CUSTOMER` dan bisa dipesan) serta verifikasi `audit_logs` (`PRODUCT_CREATE`, `PRODUCT_UPDATE`, `PRODUCT_DELETE` dengan `before_payload`/`after_payload`).
    - *Kelebihan:* Traceability penuh dari API Admin sampai ke tabel `audit_logs` (`BR-10`).
    - *Kekurangan / Blind Spot:* Sedikit beririsan dengan pengujian umum Audit Log Fase 9.

---

### Q06 — BVA Nominal Top-Up Wallet (`10rb..10jt`) & Reset Akumulasi Harian Kalender UTC (`20jt`)
- **Fase Asal:** Fase 4 (Wallet & Top-Up Limits)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/WALLET_RULES.md`, `docs/SPEC.md` §1 & `BR-18`, `docs/SRS_RINGKAS.md` (`FR-013`, `FR-014`), `docs/ERROR_CODES.md` §2.3
- **Pertanyaan:** Bagaimana strategi BVA untuk batas per transaksi (`Rp10.000..Rp10.000.000`), tipe `StrictInt`, dan batas akumulasi harian (`Rp20.000.000` per hari kalender UTC -> `422 PAYMENT_AMOUNT_OUT_OF_RANGE`) pada `POST /wallet/topup`?
- **Pilihan Strategi:**
  - **Opsi A — 2-Point BVA Dasar** (`Ketajaman: 1/4` | `~4 TC` | `Layer: API`): Top-up `10.000` & `10.000.000` (`200`), `< 10.000` (`422 PAYMENT_AMOUNT_OUT_OF_RANGE`), dan akumulasi `> 20.000.000` (`422`).
    - *Kelebihan:* Ringkas.
    - *Kekurangan / Blind Spot:* Rentan melewatkan *off-by-one* `Rp9.999` / `Rp10.000.001` / `Rp20.000.001` dan reset tengah malam UTC.
  - **Opsi B — 3-Point BVA Ketat Per-Transaksi & Akumulasi Harian** (`Ketajaman: 2/4` | `~8 TC` | `Layer: API`): Uji `9.999` (`422 PAYMENT_AMOUNT_OUT_OF_RANGE`), `10.000` (`200`), `10.000.000` (`200`), `10.000.001` (`422`); serta akumulasi harian `10.000.000 + 10.000.000 = 20.000.000` (`200`), lanjut `+ 10.000` (`422 PAYMENT_AMOUNT_OUT_OF_RANGE`).
    - *Kelebihan:* Menangkap setiap kesalahan `<` vs `<=` pada batas Rupiah `BR-18`.
    - *Kekurangan / Blind Spot:* Belum menguji reset hari kalender UTC (`00:00:00Z`) dan penolakan float/string (`StrictInt`).
  - **Opsi C — 3-Point BVA + Pergantian Hari Kalender UTC (`00:00:00Z`) + `StrictInt`** (`Ketajaman: 3/4` | `~11 TC` | `Layer: API`): Seluruh Opsi B ditambah pergeseran `/test/clock` melewati `00:00:00Z` hari UTC berikutnya (membuktikan kuota `Rp20.000.000` langsung pulih pada pergantian tanggal UTC, bukan *rolling 24h*, dengan re-login token baru), serta penolakan `amount` bertipe `float` (`10000.5`), string (`"10000"`), `0`, dan negatif (`422 VALIDATION_ERROR`).
    - *Kelebihan:* Membuktikan konvensi uang integer murni (`StrictInt`) dan batas hari kalender UTC.
    - *Kekurangan / Blind Spot:* Belum menguji isolasi kuota harian antar-user dan efek transaksi gagal terhadap kuota.
  - **Opsi D — Exhaustive Multi-User UTC Boundary + Failed-Tx Non-Accumulation & Ledger Filter** (`Ketajaman: 4/4` | `~14 TC` | `Layer: API`): Seluruh Opsi C ditambah bukti bahwa request top-up yang gagal tidak mengurangi sisa kuota harian, kuota penuh milik Customer A tidak menghalangi Customer B, serta filter `GET /me/ledger?type=TOPUP` dan paginasinya akurat.
    - *Kelebihan:* Cakupan top-up dan pembacaan buku besar tuntas tanpa celah.
    - *Kekurangan / Blind Spot:* Menambah 3 TC verifikasi isolasi & filter ledger.

---

### Q07 — Idempotensi `POST /wallet/topup`
- **Fase Asal:** Fase 4 (Wallet & Idempotency)
- **Klasifikasi:** `OPTIONAL`
- **Acuan Dokumen:** `docs/WALLET_RULES.md`, `docs/BUSINESS_RULES.md` (`BR-02`, `IMP-08`), `docs/ERD.md` §3 (`uq_payment_attempts_user_idempotency_key`)
- **Pertanyaan:** Seberapa lengkap pengujian header opsional `Idempotency-Key` pada `POST /wallet/topup`?
- **Pilihan Strategi:**
  - **Opsi A — Replay Dasar** (`Ketajaman: 1/4` | `~2 TC` | `Layer: API`): Kirim top-up 2x dengan key & `amount` sama -> `200`, saldo hanya bertambah 1x.
    - *Kelebihan:* Cepat.
    - *Kekurangan / Blind Spot:* Tidak menguji key sama dengan `amount` berbeda (`409 IDEMPOTENCY_CONFLICT`).
  - **Opsi B — Replay Identik + Konflik Nominal Berbeda + Tanpa Key** (`Ketajaman: 2/4` | `~4 TC` | `Layer: API`): Tanpa key (2x kredit), key sama + `amount` sama (1x kredit, `attempt_id` & `ledger_entry_id` sama), dan key sama + `amount` berbeda (`409 IDEMPOTENCY_CONFLICT`).
    - *Kelebihan:* Mencakup 3 cabang utama idempotensi top-up.
    - *Kekurangan / Blind Spot:* Belum menguji isolasi key antar-user (`(user_id, idempotency_key)`) dan BVA panjang header.
  - **Opsi C — Per-User Scoping + BVA Panjang Key (`1..128`) + Replay Saat Kuota Harian Penuh** (`Ketajaman: 3/4` | `~7 TC` | `Layer: API`): Seluruh Opsi B ditambah: string `Idempotency-Key` yang sama dipakai oleh Customer A dan Customer B sama-sama berhasil (`200`), key `> 128` char atau spasi kosong (`422 VALIDATION_ERROR`), serta replay key sukses lama tetap mengembalikan `200` walaupun kuota harian `Rp20.000.000` user sudah habis.
    - *Kelebihan:* Menguji interaksi halus idempotensi dengan kuota harian dan multi-tenancy.
    - *Kekurangan / Blind Spot:* Belum menguji balapan paralel simultan dengan key yang sama.
  - **Opsi D — Parallel Same-Key Race + Cross-Purpose Conflict (`topup` vs `order pay`)** (`Ketajaman: 4/4` | `~9 TC` | `Layer: API`): Seluruh Opsi C ditambah tembakan paralel 2 request `POST /wallet/topup` ber-key sama (`0` respons `500`, tepat 1 kredit ledger) serta bukti bahwa memakai ulang `Idempotency-Key` bekas `topup` pada `POST /orders/{id}/pay` oleh user yang sama ditolak `409 IDEMPOTENCY_CONFLICT` (karena keduanya berbagi `uq_payment_attempts_user_idempotency_key`!).
    - *Kelebihan:* Menemukan interaksi lintas-endpoint pada tabel `payment_attempts` yang sangat jarang terpikirkan kandidat lain!
    - *Kekurangan / Blind Spot:* Asersi paralel memerlukan toleransi pasangan status `200/200` atau `200/409` tanpa `500`.

---

### Q08 — Konkurensi Saldo (`FOR UPDATE`) & Invarian Buku Besar (`balance == SUM(ledger)`)
- **Fase Asal:** Fase 4 (Wallet Row-Locking & Financial Invariants)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/WALLET_RULES.md`, `docs/BUSINESS_RULES.md` (`BR-01`, `BR-09`), `docs/BUG_INJECTION.md` (`BUG_NEGATIVE_BALANCE`), `docs/RISK_NOTES.md` §1
- **Pertanyaan:** Bagaimana kita membuktikan anti-saldo negatif (`BR-01`) dan konsistensi `wallets.balance == SUM(wallet_ledger.amount)` (`BR-09`) di bawah transaksi bersamaan?
- **Pilihan Strategi:**
  - **Opsi A — Verifikasi Saldo & Ledger Sekuensial** (`Ketajaman: 1/4` | `~3 TC` | `Layer: API`): Top-up -> bayar -> cek saldo == jumlah ledger; bayar melebihi saldo secara sekuensial -> `409 INSUFFICIENT_BALANCE`.
    - *Kelebihan:* Sederhana.
    - *Kekurangan / Blind Spot:* **Gagal menangkap `BUG_NEGATIVE_BALANCE`** karena tidak ada eksekusi paralel!
  - **Opsi B — 2 Pembayaran Paralel Berebut Saldo Pas-Pasan** (`Ketajaman: 2/4` | `~5 TC` | `Layer: API`): Saldo `Rp100.000`, 2 order `PENDING_PAYMENT` masing-masing `Rp100.000` ditembak paralel -> tepat `1` menang (`200 PAID`), `1` ditolak (`409 INSUFFICIENT_BALANCE`), saldo akhir `Rp0`, dan `GET /test/invariants` -> `ok: true`.
    - *Kelebihan:* Langsung membunuh `BUG_NEGATIVE_BALANCE` secara deterministik di API test.
    - *Kekurangan / Blind Spot:* Hanya menguji kontensi 2 request.
  - **Opsi C — N-Way Parallel Burst (`5–10` Request) + Interleaved Topup/Pay/Refund + Invariants** (`Ketajaman: 3/4` | `~8 TC` | `Layer: API`): Uji `6` order paralel masing-masing `Rp50.000` memperebutkan saldo `Rp100.000` (-> tepat `2` `PAID`, `4` `409 INSUFFICIENT_BALANCE`), uji `topup` paralel bersamaan dengan `pay`, verifikasi tanda entri ledger (`TOPUP > 0`, `PURCHASE < 0`, `REFUND > 0`), serta `GET /test/invariants` -> `ok: true`.
    - *Kelebihan:* Menguji penuh ketahanan `SELECT ... FOR UPDATE` pada skenario kontensi multi-arah.
    - *Kekurangan / Blind Spot:* Masih terbatas pada konkurensi klien Node tunggal.
  - **Opsi D — API Parallel Burst + Dedicated `k6 concurrency-pay` High-VU Stress** (`Ketajaman: 4/4` | `~10 TC` | `Layer: API + k6`): Seluruh Opsi C ditambah skenario `k6 concurrency-pay` (`20+ VU` serentak menyerbu saldo terbatas) diikuti pemeriksaan otomatis `GET /test/invariants` pada `teardown()`.
    - *Kelebihan:* Pembuktian ganda di lapisan fungsional CI maupun di bawah tekanan pool koneksi nyata.
    - *Kekurangan / Blind Spot:* Memelihara skrip di Playwright API dan `k6`.

---

### Q09 — Pembuatan Order: Pengabaian Harga Klien (`IMP-06`), Merge Duplikat, `as_draft`, & Matriks `customer_id`
- **Fase Asal:** Fase 5 (Pembuatan Pesanan)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/ORDER_STATE_MACHINE.md`, `docs/SRS_RINGKAS.md` (`FR-016`), `docs/BUSINESS_RULES.md` (`IMP-06`, `IMP-07`, `IMP-08`), `docs/API_CATALOG.md` §6
- **Pertanyaan:** Seberapa dalam pengujian `POST /orders` untuk mode `as_draft` (`false` -> `PENDING_PAYMENT` `+15m` vs `true` -> `DRAFT`), pengabaian `unit_price`/`price` dari klien (`IMP-06`), penggabungan `product_id` duplikat, idempotensi order, dan aturan `customer_id` (`IMP-07`)?
- **Pilihan Strategi:**
  - **Opsi A — Buat Order Default & Oleh CS Dasar** (`Ketajaman: 1/4` | `~4 TC` | `Layer: API`): `CUSTOMER` buat order default (`201`, `PENDING_PAYMENT`), `as_draft: true` (`DRAFT`), `CS` buat order dengan `customer_id` (`201`), dan `items: []` (`422`).
    - *Kelebihan:* Mencakup alur dasar.
    - *Kekurangan / Blind Spot:* Tidak menguji manipulasi harga dari klien (`unit_price: 1`), penggabungan baris produk kembar, maupun percobaan `CUSTOMER` mengisi `customer_id`.
  - **Opsi B — Matriks `customer_id` (`IMP-07`) + Anti-Price-Tampering (`IMP-06`)** (`Ketajaman: 2/4` | `~8 TC` | `Layer: API`): Opsi A ditambah: klien mengirim `unit_price: 1` / `price: 0` -> diabaikan dan tetap memakai `products.price` DB (`IMP-06`); `CUSTOMER` mengirim `customer_id` (milik orang lain atau diri sendiri) -> `403 FORBIDDEN`; `CS`/`ADMIN` tanpa `customer_id` -> `422`; produk `active=false` -> `404 NOT_FOUND`.
    - *Kelebihan:* Menutup celah keamanan manipulasi harga klien dan otorisasi `customer_id`.
    - *Kekurangan / Blind Spot:* Belum menguji penggabungan `product_id` duplikat, target customer `SUSPENDED` vs target non-customer, dan `Idempotency-Key` pada `POST /orders`.
  - **Opsi C — Merge Duplicate `product_id` + Target Validation + Order Idempotency** (`Ketajaman: 3/4` | `~13 TC` | `Layer: API`): Seluruh Opsi B ditambah: mengirim `[{product_id: P1, qty: 2}, {product_id: P1, qty: 3}]` digabung menjadi 1 baris `order_items` dengan `qty = 5` (`IMP-06`); `CS` menunjuk `customer_id` milik akun `CS`/`ADMIN` (`404 NOT_FOUND`) atau akun `CUSTOMER` berstatus `SUSPENDED` (`403 FORBIDDEN`); `qty <= 0` (`422`); serta replay & konflik `Idempotency-Key` pada `POST /orders` (`201` idempoten vs `409 IDEMPOTENCY_CONFLICT`).
    - *Kelebihan:* Menutup seluruh aturan eksplisit dan implisit `create_order`.
    - *Kekurangan / Blind Spot:* Belum menguji balapan paralel key sama pada pembuatan order dan filter tanggal `GET /orders`.
  - **Opsi D — Exhaustive Order Creation, Parallel Order Idempotency, & List Filter BVA** (`Ketajaman: 4/4` | `~16 TC` | `Layer: API`): Seluruh Opsi C ditambah balapan paralel `POST /orders` ber-`Idempotency-Key` sama, isolasi key antar-user, serta filter `GET /orders` (`status`, `date_from`, `date_to`, `date_from > date_to` -> `422`, paginasi).
    - *Kelebihan:* Cakupan pembuatan dan pencarian order tuntas menyeluruh.
    - *Kekurangan / Blind Spot:* Menambah 3 TC filter & balapan pembuatan order.

---

### Q10 — Matriks Transisi `OrderStatus` (`10 x 10`: `11` Sah vs `89` Terlarang)
- **Fase Asal:** Fase 5 (Mesin Status Pesanan)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/STATE_TRANSITIONS.md` §1.1–1.4, `docs/SPEC.md` §3, `docs/BUG_INJECTION.md` (`BUG_STATE_SKIP`)
- **Pertanyaan:** Dari matriks `10 x 10` `OrderStatus` (`11` transisi sah + `89` pasangan terlarang), seberapa luas cakupan pengujian transisi state kita?
- **Pilihan Strategi:**
  - **Opsi A — Happy Path `11` Transisi Sah Saja** (`Ketajaman: 1/4` | `~6 TC` | `Layer: API`): Hanya menguji ke-11 garis transisi positif.
    - *Kelebihan:* Cepat.
    - *Kekurangan / Blind Spot:* **Gagal menangkap `BUG_STATE_SKIP` (`PAID -> COMPLETED` langsung)** karena tidak menguji transisi negatif!
  - **Opsi B — `11` Sah + `~12` Transisi Terlarang Berisiko Tinggi** (`Ketajaman: 2/4` | `~14 TC` | `Layer: API`): Ke-11 transisi sah ditambah *skip-state* `PAID -> COMPLETED` (`409 INVALID_STATE_TRANSITION`), mundur `PROCESSING -> PAID` (`409`), cancel setelah `PAID` (`409`), refund saat `PROCESSING` (`409`), dan ubah promo setelah `PAID` (`409`).
    - *Kelebihan:* Langsung menangkap `BUG_STATE_SKIP` dan jebakan utama state machine.
    - *Kekurangan / Blind Spot:* Belum memverifikasi seluruh status terminal terhadap semua endpoint mutasi.
  - **Opsi C — Endpoint-Driven Full Negative Sweep Lintas `10` Status** (`Ketajaman: 3/4` | `~22 TC data-driven` | `Layer: API`): Siapkan order di ke-10 status via `POST /test/seed` lalu jalankan loop data-driven terhadap seluruh endpoint pemicu (`submit`, `cancel`, `pay`, `status->PROCESSING`, `status->COMPLETED`, `refund`, `apply-promo`, `DELETE promo`) dan pastikan seluruh kombinasi tidak sah ditolak `409` (`403` bila `CUSTOMER` ke `/status`).
    - *Kelebihan:* Sangat cepat berkat `POST /test/seed` (mendukung ke-10 status dalam 1 call!) dan menutup semua pintu HTTP.
    - *Kekurangan / Blind Spot:* Pasangan transisi internal antar-status yang tidak punya endpoint khusus belum diverifikasi sebagai matriks `100` sel penuh di unit level.
  - **Opsi D — Exhaustive `10 x 10` (`100` Sel) API + Unit Property Proof** (`Ketajaman: 4/4` | `~25 TC + 100-cell parameterized` | `Layer: API + Unit`): Seluruh Opsi C di lapisan HTTP API ditambah verifikasi parameterized `100/100` pasangan `(from_status, to_status)` pada `validate_order_transition` sehingga setiap sel pada `STATE_TRANSITIONS.md` §1.3 terbukti `11` sah dan `89` ditolak.
    - *Kelebihan:* Bukti kelengkapan matematis `100%` atas tabel transisi tunggal `SPEC.md` §3.
    - *Kekurangan / Blind Spot:* Memadukan 1 file parameterized API + 1 file property unit test.

---

### Q11 — Kedaluwarsa Otomatis `PENDING_PAYMENT` (`15 Menit` / `900s`, `BR-04`) & Pembatalan Order
- **Fase Asal:** Fase 5 (Kedaluwarsa `15 Menit` & Pembatalan)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/ORDER_STATE_MACHINE.md`, `docs/SPEC.md` §1 & `BR-04`, `docs/STATE_TRANSITIONS.md` §1.2, `docs/TEST_HOOKS.md` §3.C–D
- **Pertanyaan:** Bagaimana pengujian jendela kedaluwarsa **`15 menit` (`900` detik)** pada `PENDING_PAYMENT`, baik lewat real-time guard (`pay`/`cancel`/`promo`) maupun batch job `POST /test/run-expiry`?
- **Pilihan Strategi:**
  - **Opsi A — Expire & Cancel Dasar** (`Ketajaman: 1/4` | `~3 TC` | `Layer: API`): Buat order -> geser `/test/clock` `+16 menit` (`960s`) -> jalankan `/test/run-expiry` -> status jadi `EXPIRED`; serta cancel order aktif -> `CANCELLED`.
    - *Kelebihan:* Sederhana.
    - *Kekurangan / Blind Spot:* Tidak menguji titik batas detik ke-`899` vs `900` dan real-time auto-expire sebelum job dijalankan.
  - **Opsi B — 3-Point BVA Detik `899s` vs `900s` + Real-Time Guard** (`Ketajaman: 2/4` | `~6 TC` | `Layer: API`): Pada `+899s` (`14m59s`, setelah refresh token) `pay` atau `cancel` berhasil (`200`); pada order kedua tepat di `+900s` (`15m00s`, `clock.now() == expires_at`) memanggil `pay`, `cancel`, atau `apply-promo` **tanpa** `run-expiry` otomatis mentransisikan order ke `EXPIRED` dan menolak aksi dengan `409 INVALID_STATE_TRANSITION`.
    - *Kelebihan:* Menguji batas eksklusif `< 900s` vs `>= 900s` dan real-time expiry guard secara presisi.
    - *Kekurangan / Blind Spot:* Belum menguji dampak expire/cancel terhadap `payment_attempts` berstatus `PENDING` (`delayed-callback`).
  - **Opsi C — 3-Point BVA `900s` + Pengguguran `payment_attempts` `PENDING` & Utuhnya Kuota Promo** (`Ketajaman: 3/4` | `~9 TC` | `Layer: API`): Seluruh Opsi B ditambah order yang memiliki attempt `PENDING` (`delayed-callback`) dan memakai promo: saat di-`cancel` (sebelum `900s`) attempt menjadi `CANCELLED`, sedangkan saat di-expire (`>= 900s`) attempt menjadi `EXPIRED`, saldo tetap utuh, dan `promos.used` tetap `0`.
    - *Kelebihan:* Memverifikasi konsistensi lintas `orders`, `payment_attempts`, dan `promos`.
    - *Kekurangan / Blind Spot:* Belum menguji penyapuan batch multi-order pada `POST /test/run-expiry`.
  - **Opsi D — Batch Multi-Order Expiry Sweep & Idempotent Re-Run** (`Ketajaman: 4/4` | `~11 TC` | `Layer: API`): Seluruh Opsi C ditambah penyapuan campuran 5 order (`DRAFT` lama, `PENDING_PAYMENT` `899s`, `PENDING_PAYMENT` `900s`, `PAID`, `CANCELLED`) dengan `POST /test/run-expiry` 2x berturut-turut -> panggilan ke-1 hanya meng-expire tepat order `900s` (`expired_count: 1`), panggilan ke-2 melaporkan `expired_count: 0`.
    - *Kelebihan:* Membuktikan ketepatan selektor SQL `ix_orders_status_expires_at` dan idempotensi job.
    - *Kekurangan / Blind Spot:* Membutuhkan refresh sesi JWT setelah geser jam `900s`.

---

### Q12 — Aritmetika Diskon Promo (`bps` Pembulatan `floor`, `max_discount`, Penggantian Promo, & Order `Rp0`)
- **Fase Asal:** Fase 6 (Mesin Kalkulasi Promo)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/PROMO_RULES.md`, `docs/SPEC.md` §5, `docs/BUSINESS_RULES.md` (`IMP-09`), `docs/BUG_INJECTION.md` (`BUG_WRONG_ROUNDING`)
- **Pertanyaan:** Seberapa tajam pengujian rumus diskon `PERCENT` (`(subtotal * value) // 10000`), plafon `max_discount`, klem `FIXED <= subtotal`, penggantian promo sebelum `PAID`, dan pelunasan order gratis `orders.total == 0`?
- **Pilihan Strategi:**
  - **Opsi A — Sampel Angka Bulat `PERCENT` & `FIXED`** (`Ketajaman: 1/4` | `~3 TC` | `Layer: API`): Pasang `HEMAT10` pada `Rp100.000` (`discount = 10.000`), `POTONG15RB` pada `Rp50.000` (`discount = 15.000`), dan lepas promo (`DELETE`).
    - *Kelebihan:* Cepat.
    - *Kekurangan / Blind Spot:* **Gagal menangkap `BUG_WRONG_ROUNDING`** karena `100.000 * 1000` habis dibagi `10000` tanpa sisa pecahan!
  - **Opsi B — Vektor Pecahan `bps` (`floor` vs `ceil`) + Cap `max_discount` + Clamping `FIXED`** (`Ketajaman: 2/4` | `~6 TC` | `Layer: API`): Uji vektor tidak habis dibagi `10000` (mis. `subtotal = 21.500` × `value = 333 bps` -> `7.159.500 // 10000 = 715` Rupiah, **bukan `716`**!), plafon `max_discount` (`HEMAT10` pada `Rp500.000` tertahan di `Rp25.000`), dan `FIXED` `> subtotal` diklem menjadi `discount = subtotal, total = 0`.
    - *Kelebihan:* Langsung membunuh `BUG_WRONG_ROUNDING`.
    - *Kekurangan / Blind Spot:* Belum menguji pelunasan & larangan refund pada order `orders.total == 0` (`IMP-09`).
  - **Opsi C — Data-Driven `bps` Matrix + Siklus Penuh Order Gratis `total == 0` + Ganti Promo Sebelum `PAID`** (`Ketajaman: 3/4` | `~10 TC` | `Layer: API`): Seluruh Opsi B dengan vektor sisa `.01`, `.50`, `.99` Rupiah, ditambah: memasang promo kedua pada order `DRAFT` maupun `PENDING_PAYMENT` otomatis menggantikan promo pertama (`SPEC.md` §5); serta melunasi order `total == 0` (`10000 bps`) -> langsung `PAID`, `promos.used += 1`, terbit `Invoice` `Rp0`, **`attempt_id == null` & `0` baris baru di `wallet_ledger`**, dan refund ditolak `422 VALIDATION_ERROR`.
    - *Kelebihan:* Menutup seluruh *edge case* matematis dan constraint DB `amount > 0` (`IMP-09`).
    - *Kekurangan / Blind Spot:* Belum mencakup validasi batas skema CRUD `/admin/promos`.
  - **Opsi D — Admin Promo Schema BVA (`1..10000 bps`, `quota >= used`, `FIXED` tanpa `max_discount`)** (`Ketajaman: 4/4` | `~14 TC` | `Layer: API`): Seluruh Opsi C ditambah CRUD `/admin/promos`: `PERCENT value` (`0` -> `422`, `1`, `10000`, `10001` -> `422`), `FIXED` dengan `max_discount != null` -> `422`, `valid_to <= valid_from` -> `422`, `PUT` menurunkan `quota < used` -> `422`, kode duplikat case-insensitive -> `409 CONFLICT`, serta jejak `PROMO_CREATE/UPDATE/DELETE` di `audit_logs`.
    - *Kelebihan:* Menuntaskan baik mesin kalkulasi maupun seluruh aturan CRUD Admin Promo.
    - *Kekurangan / Blind Spot:* Menambah 4 TC administrasi promo.

---

### Q13 — Decision Table Kelayakan Promo (`BR-03`), Urutan Prioritas Error, & Re-Validasi Saat `pay`
- **Fase Asal:** Fase 6 (Validasi Kelayakan Promo)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/PROMO_RULES.md`, `docs/SPEC.md` `BR-03`, `docs/BUSINESS_RULES.md` (`BR-03`), `docs/BUG_INJECTION.md` (`BUG_PROMO_EXPIRED_OK`)
- **Pertanyaan:** Bagaimana kita menyusun Decision Table untuk syarat promo (`active` -> `404`, jendela `[valid_from, valid_to]` -> `422 PROMO_EXPIRED`, `used < quota` -> `422 PROMO_QUOTA_EXHAUSTED`, `subtotal >= min_spend` -> `422 PROMO_MIN_SPEND`) saat `apply-promo` maupun re-validasi saat `pay`?
- **Pilihan Strategi:**
  - **Opsi A — Single-Fault Memakai Promo Seed** (`Ketajaman: 1/4` | `~4 TC` | `Layer: API`): Uji `EXPIRED20` (`422 PROMO_EXPIRED`), `HABIS50` (`422 PROMO_QUOTA_EXHAUSTED`), `SULTAN25` pada belanja kecil (`422 PROMO_MIN_SPEND`), dan kode tidak ada (`404 NOT_FOUND`).
    - *Kelebihan:* Cepat dan langsung menangkap `BUG_PROMO_EXPIRED_OK`.
    - *Kekurangan / Blind Spot:* Tidak menguji batas presisi `min_spend - 1` vs `min_spend`, detik batas `valid_from`/`valid_to`, maupun promo yang berubah tidak valid tepat sebelum `pay`.
  - **Opsi B — Decision Table + 3-Point BVA `min_spend` & Jendela Waktu Inklusif** (`Ketajaman: 2/4` | `~9 TC` | `Layer: API`): Uji promo `active=false` (`404 NOT_FOUND`), BVA `min_spend` (`subtotal = min_spend - 1` -> `422 PROMO_MIN_SPEND` vs `subtotal == min_spend` -> `200`), serta BVA detik inklusif (`valid_from - 1s` -> `422 PROMO_EXPIRED`, tepat `valid_from` -> `200`, tepat `valid_to` -> `200`, `valid_to + 1s` -> `422 PROMO_EXPIRED`).
    - *Kelebihan:* Sangat tajam menguji operator inklusif di kedua ujung tanggal dan minimum belanja.
    - *Kekurangan / Blind Spot:* Belum menguji *Time-of-Check to Time-of-Use* antara `apply-promo` dan `POST /orders/{id}/pay`.
  - **Opsi C — Decision Table + BVA + Re-Validasi Saat Pelunasan (`Mid-Flight Invalidation`)** (`Ketajaman: 3/4` | `~12 TC` | `Layer: API`): Seluruh Opsi B ditambah skenario: promo berhasil dipasang pada order `PENDING_PAYMENT`, lalu sebelum `POST /orders/{id}/pay` dipanggil: (a) waktu melewati `valid_to` -> `/pay` menolak `422 PROMO_EXPIRED`, (b) Admin men-soft-delete promo -> `/pay` menolak `404 NOT_FOUND`, (c) kuota habis oleh order lain -> `/pay` menolak `422 PROMO_QUOTA_EXHAUSTED` (tanpa memotong saldo!).
    - *Kelebihan:* Membuktikan re-validasi atomik pada saat pembayaran tidak bisa di-bypass dengan memasang promo lebih awal.
    - *Kekurangan / Blind Spot:* Urutan prioritas saat >1 syarat gagal bersamaan belum dikunci.
  - **Opsi D — Full Multi-Condition Priority & Case-Insensitive Code Normalization** (`Ketajaman: 4/4` | `~15 TC` | `Layer: API`): Seluruh Opsi C ditambah normalisasi input kode huruf kecil/spasi (`"  hemat10  "` -> cocok `HEMAT10`) serta kombinasi multi-syarat gagal bersamaan untuk memverifikasi urutan evaluasi deterministik `404` -> `422 PROMO_EXPIRED` -> `422 PROMO_QUOTA_EXHAUSTED` -> `422 PROMO_MIN_SPEND`.
    - *Kelebihan:* Mendokumentasikan dan memverifikasi setiap cabang `validate_promo_for_order` secara menyeluruh.
    - *Kekurangan / Blind Spot:* Pengujian prioritas multi-kondisi terikat pada urutan `if` di `promo_service.py` (ditandai `P2`).

---

### Q14 — Konkurensi Kuota Promo (`promos.used`), Siklus Batal/Expire, & Pengembalian Kuota Saat Refund (`IMP-10`)
- **Fase Asal:** Fase 6 & 8 (Siklus Hidup Kuota Promo)
- **Klasifikasi:** `OPTIONAL`
- **Acuan Dokumen:** `docs/PROMO_RULES.md`, `docs/SPEC.md` §5, `docs/BUSINESS_RULES.md` (`IMP-10`), `docs/ERD.md` §3 (`ck_promos_used_within_quota`)
- **Pertanyaan:** Bagaimana pengujian atas aturan bahwa `promos.used` hanya bertambah saat `PAID`, **dikembalikan (`used -= 1`) saat refund disetujui (`APPROVED`)**, dan tidak pernah menembus `quota` di bawah pembayaran paralel?
- **Pilihan Strategi:**
  - **Opsi A — Habis Kuota Sekuensial** (`Ketajaman: 1/4` | `~2 TC` | `Layer: API`): Seed promo `quota=1`, bayar 1 order -> `used=1`; order ke-2 ditolak `422 PROMO_QUOTA_EXHAUSTED`.
    - *Kelebihan:* Cepat.
    - *Kekurangan / Blind Spot:* Tidak menguji balapan paralel maupun pengembalian kuota saat refund `APPROVED`.
  - **Opsi B — Pre-Applied Quota Contention + Pengembalian Kuota Saat Refund `APPROVED` vs `REJECTED`** (`Ketajaman: 2/4` | `~5 TC` | `Layer: API`): 2 order memasang promo `quota=1` sebelum bayar; order 1 bayar (`used=1`), order 2 gagal bayar (`422 PROMO_QUOTA_EXHAUSTED`); saat order 1 diajukan refund dan **di-approve**, `used` turun kembali ke `0` sehingga order 2 kini berhasil dibayar (`200 PAID`)! Sebaliknya bila refund **di-reject** atau order belum bayar di-`cancel`, `used` tidak berkurang salah.
    - *Kelebihan:* Menguji siklus hidup penuh kuota promo lintas modul Order, Payment, dan Refund (`SPEC.md` §5 & `IMP-10`).
    - *Kekurangan / Blind Spot:* Eksekusi masih berurutan, belum paralel simultan.
  - **Opsi C — Parallel Race pada Kuota Terakhir (`Promise.all`) + Refund Quota Restoration** (`Ketajaman: 3/4` | `~7 TC` | `Layer: API`): Seluruh Opsi B ditambah `5` order `PENDING_PAYMENT` yang sama-sama memegang promo `quota=2` menembak `/pay` secara paralel -> tepat `2` menang `PAID` (`used == 2`), `3` ditolak `422 PROMO_QUOTA_EXHAUSTED` (saldo ke-3 pelanggan utuh), dan `GET /test/invariants` hijau.
    - *Kelebihan:* Membuktikan row-lock `Promo` + `ck_promos_used_within_quota` tahan balapan paralel.
    - *Kekurangan / Blind Spot:* Belum menguji habisnya kuota di tengah mode asinkron `delayed-callback`.
  - **Opsi D — Parallel Promo Race + Delayed-Callback Quota Exhaustion Rollback** (`Ketajaman: 4/4` | `~9 TC` | `Layer: API`): Seluruh Opsi C ditambah skenario: Order A memulai bayar `delayed-callback` (`attempt = PENDING`) saat sisa `quota = 1`, lalu Order B membayar sinkron (`mode = success`) menghabiskan kuota (`used == quota`), kemudian webhook `PAID` untuk Order A datang -> memastikan savepoint callback menggagalkan pelunasan Order A tanpa melanggar `ck_promos_used_within_quota` dan tanpa memotong saldo Order A!
    - *Kelebihan:* Menjangkau interaksi savepoint transaksi paling rumit di `payment_service.py`.
    - *Kekurangan / Blind Spot:* Setup multi-aktor sinkron + asinkron dalam satu test.

---

### Q15 — Pembayaran Wallet & Idempotensi Wajib `POST /orders/{id}/pay` (`BR-02`)
- **Fase Asal:** Fase 7 (Pembayaran & Idempotensi Wajib)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/PAYMENT_FLOW.md`, `docs/SPEC.md` `BR-02` & `BR-16`, `docs/BUSINESS_RULES.md` (`IMP-08`), `docs/BUG_INJECTION.md` (`BUG_DOUBLE_CHARGE`)
- **Pertanyaan:** Bagaimana cakupan pengujian header **wajib** `Idempotency-Key` dan fingerprint payload (`order_id`, `note`) pada `POST /orders/{order_id}/pay`?
- **Pilihan Strategi:**
  - **Opsi A — Header Wajib & Replay Sama** (`Ketajaman: 1/4` | `~3 TC` | `Layer: API`): Tanpa `Idempotency-Key` -> `422 VALIDATION_ERROR`; kirim 2x dengan key & body sama pada order `PAID` -> `200`, saldo hanya terpotong 1x (`1` baris `PURCHASE` di ledger).
    - *Kelebihan:* Langsung menangkap `BUG_DOUBLE_CHARGE`.
    - *Kekurangan / Blind Spot:* Tidak menguji konflik key sama pada `order_id` atau `note` berbeda (`409 IDEMPOTENCY_CONFLICT`).
  - **Opsi B — Matriks 4 Cabang Idempotency-Key Pembayaran** (`Ketajaman: 2/4` | `~6 TC` | `Layer: API`): (1) Tanpa/kosong key -> `422`; (2) Key sama + `order_id` & `note` sama -> `200` idempoten (tanpa debit ulang); (3) Key sama tetapi `order_id` berbeda **atau** `note` berbeda -> `409 IDEMPOTENCY_CONFLICT`; (4) Key **baru** pada order yang sudah `PAID` -> `409 INVALID_STATE_TRANSITION`.
    - *Kelebihan:* Menutup seluruh cabang `BR-02` pada pembayaran.
    - *Kekurangan / Blind Spot:* Belum menguji pembatalan attempt `PENDING` lama saat key baru dikirim (`BR-16`) dan replay pada attempt `FAILED`.
  - **Opsi C — 4 Cabang + Replay `FAILED` vs Retry Key Baru + Auto-Cancel Stale `PENDING` (`BR-16`)** (`Ketajaman: 3/4` | `~9 TC` | `Layer: API`): Seluruh Opsi B ditambah: replay key sama pada attempt `FAILED` mengembalikan `FAILED` idempoten; retry dengan key baru saat mode pulih `success` melunasi order; mengirim `/pay` dengan key baru ketika masih ada attempt `PENDING` (`delayed-callback`) otomatis mengubah attempt lama menjadi `CANCELLED` (`BR-16`); serta BVA panjang header (`128` vs `129` char -> `422`).
    - *Kelebihan:* Memverifikasi penuh `BR-02` dan `BR-16`.
    - *Kekurangan / Blind Spot:* Belum menguji klik ganda paralel simultan pada order yang sama.
  - **Opsi D — Simultaneous Same-Key & Different-Key Parallel Pay Contention** (`Ketajaman: 4/4` | `~11 TC` | `Layer: API`): Seluruh Opsi C ditambah tembakan paralel 2 request `/pay` ke `order_id` yang sama: (a) dengan `Idempotency-Key` identik, dan (b) dengan 2 `Idempotency-Key` berbeda -> keduanya dijamin hanya memotong saldo tepat 1x, menerbitkan 1 `Invoice`, dan tidak menghasilkan `500`.
    - *Kelebihan:* Membuktikan ketahanan lock `Order -> Wallet` terhadap klik ganda agresif di produksi.
    - *Kekurangan / Blind Spot:* Memerlukan asersi berbasis jumlah mutasi ledger & status akhir.

---

### Q16 — 4 Mode Fake Gateway, Webhook HMAC Forensik (`BR-13`), Deduplikasi (`BR-11`/`BR-12`), & Late Callback (`BR-15`)
- **Fase Asal:** Fase 7 (Fake Gateway & Webhook Callback)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/PAYMENT_FLOW.md`, `docs/SPEC.md` `BR-11`..`BR-13` & `BR-15`, `docs/STATE_TRANSITIONS.md` §2
- **Pertanyaan:** Seberapa dalam pengujian 4 mode Fake Gateway (`success`, `fail`, `timeout`, `delayed-callback`), pencatatan forensik HMAC gagal (`BR-13`), deduplikasi `provider_event_id` (`BR-11`), aturan status attempt maju-saja (`BR-12`), dan callback terlambat pada order `EXPIRED`/`CANCELLED` (`BR-15`)?
- **Pilihan Strategi:**
  - **Opsi A — 4 Mode & HMAC Dasar** (`Ketajaman: 1/4` | `~4 TC` | `Layer: API`): Uji `success` (`PAID`), `fail` & `timeout` (`FAILED`), `delayed-callback` + webhook `PAID` ber-HMAC valid (`200`), dan webhook signature salah (`401 WEBHOOK_SIGNATURE_INVALID`).
    - *Kelebihan:* Mencakup alur dasar keempat mode gateway.
    - *Kekurangan / Blind Spot:* Tidak memverifikasi bukti forensik `payment_events(signature_valid=false)` (`BR-13`), deduplikasi `BR-11`, maupun anti-mundur `BR-12`.
  - **Opsi B — 4 Mode + Forensik `BR-13` + Deduplikasi `BR-11` + Forward-Only `BR-12`** (`Ketajaman: 2/4` | `~8 TC` | `Layer: API`): Buktikan signature salah/hilang mengembalikan `401 WEBHOOK_SIGNATURE_INVALID` namun tetap menyimpan baris di `payment_events` tanpa mengubah status order; kirim ulang `provider_event_id` sama -> `200 {duplicate: true}` tanpa debit ganda (`BR-11`); kirim event baru berstatus `PENDING`/`FAILED` setelah attempt `PAID` -> `200 {processing_result: "IGNORED_TERMINAL_PAID"}` (`BR-12`).
    - *Kelebihan:* Menutup ke-3 aturan kontrak webhook (`BR-11`, `BR-12`, `BR-13`).
    - *Kekurangan / Blind Spot:* Belum menguji callback `PAID` yang datang terlambat setelah order `EXPIRED` (`BR-15`) atau `CANCELLED`.
  - **Opsi C — `BR-11..13` + Late Callback pada Order `EXPIRED` (`BR-15`) & `CANCELLED`** (`Ketajaman: 3/4` | `~11 TC` | `Layer: API`): Seluruh Opsi B ditambah: inisiasi `delayed-callback` (`attempt = PENDING`), biarkan order `EXPIRED` (`+900s` + `run-expiry`), lalu kirim callback `PAID` ber-HMAC valid -> wajib merespons `200 {processing_result: "ORDER_NOT_PAYABLE_EXPIRED"}`, order **tetap `EXPIRED`**, saldo tidak terpotong, dan tercatat `LATE_CALLBACK_ON_EXPIRED_ORDER` di `audit_logs` (`BR-15`)! Uji pula callback setelah order di-`cancel`.
    - *Kelebihan:* Memverifikasi penanganan *late settlement* sesuai `BR-15` sampai ke `audit_logs`.
    - *Kekurangan / Blind Spot:* Belum menguji balapan simultan `cancel` vs `callback PAID` dan kondisi saldo habis saat callback datang.
  - **Opsi D — Parallel Cancel-vs-Callback Race + Insufficient Balance at Callback Time & Prefix `sha256=`** (`Ketajaman: 4/4` | `~14 TC` | `Layer: API`): Seluruh Opsi C ditambah: balapan paralel `POST /orders/{id}/cancel` vs `POST /payments/callback (PAID)` (konsistensi atomik tanpa pernah ada debit pada order `CANCELLED`), saldo pelanggan keburu terpakai untuk order lain sebelum callback `PAID` tiba (tidak boleh membuat saldo negatif atau invoice tanpa debit), serta dukungan format header `X-Webhook-Signature` baik raw hex maupun `sha256=<hex>` dan modifikasi 1 spasi pada `raw_body` -> `401`.
    - *Kelebihan:* Ketajaman kelas produksi penuh pada integrasi webhook pembayaran.
    - *Kekurangan / Blind Spot:* Membutuhkan helper penandatangan HMAC-SHA256 raw bytes di test suite.

---

### Q17 — Penerbitan Invoice HTML (`NB-YYYYMM-XXXXXX`), XSS Escaping, & Kontrol Akses Faktur
- **Fase Asal:** Fase 8 (Invoice)
- **Klasifikasi:** `OPTIONAL`
- **Acuan Dokumen:** `docs/REFUND_RULES.md` §1–2, `docs/SRS_RINGKAS.md` (`FR-022`..`FR-024`), `docs/UI_TESTIDS.md` §3.B
- **Pertanyaan:** Seberapa rinci pengujian `GET /orders/{order_id}/invoice`?
- **Pilihan Strategi:**
  - **Opsi A — Ambil Invoice Setelah Lunas** (`Ketajaman: 1/4` | `~2 TC` | `Layer: API`): Order `PAID` -> `200 text/html` memuat `NB-`; order `PENDING_PAYMENT` -> `404 NOT_FOUND`.
    - *Kelebihan:* Sangat cepat.
    - *Kekurangan / Blind Spot:* Tidak memverifikasi rincian angka, anti-IDOR, maupun escaping HTML.
  - **Opsi B — Validasi Elemen `invoice-*`, Angka Tagihan, Status Belum Bayar, & Anti-IDOR** (`Ketajaman: 2/4` | `~5 TC` | `Layer: API`): Verifikasi pola `NB-YYYYMM-XXXXXX`, header `X-Content-Type-Options: nosniff`, kecocokan `invoice-subtotal-amount`, `invoice-discount-amount`, `invoice-total-amount` & `invoice-row-<SKU>`, `404` pada order belum bayar & order customer lain (`BR-07`), serta `200` bagi `CS`/`ADMIN`.
    - *Kelebihan:* Memastikan kebenaran angka finansial dan keamanan akses faktur.
    - *Kekurangan / Blind Spot:* Belum menguji keunikan sequence saat pembayaran paralel, reset bulanan `YYYYMM`, dan XSS escaping.
  - **Opsi C — Parallel Sequence Uniqueness + Month Rollover + Stored-XSS Escaping + Post-Refund Access** (`Ketajaman: 3/4` | `~8 TC` | `Layer: API`): Seluruh Opsi B ditambah: pembayaran paralel menghasilkan nomor `NB-YYYYMM-XXXXXX` unik tanpa bentrok (`pg_advisory_xact_lock`), pergantian bulan di `/test/clock` mereset akhiran ke `-000001`, karakter `<script>` pada `full_name` pelanggan ter-escape aman di HTML invoice, serta invoice tetap dapat dibuka (`200`) dengan status terkini setelah `COMPLETED` / `REFUNDED` dan pada order `Rp0`.
    - *Kelebihan:* Menutup keamanan *Stored XSS*, konkurensi sequence bulanan, dan persistensi dokumen.
    - *Kekurangan / Blind Spot:* Belum memverifikasi rendering iframe pratinjau lewat proxy BFF Next.js di browser.
  - **Opsi D — API + BFF Iframe Rendering & Masked Visual Check di Playwright UI** (`Ketajaman: 4/4` | `~10 TC` | `Layer: API + E2E`): Seluruh Opsi C ditambah verifikasi pembukaan `order-invoice-iframe` (`/api/backend/orders/<id>/invoice`) pada halaman `/orders/[id]` di Playwright Browser.
    - *Kelebihan:* Membuktikan proxy BFF meneruskan konten `text/html` berautentikasi cookie secara utuh.
    - *Kekurangan / Blind Spot:* Menambah pengecekan frame DOM di Playwright E2E.

---

### Q18 — Pengajuan Refund: BVA Jendela `7 Hari` Inklusif (`604.800s`), Status Asal, & Maksimal 1x/Order (`BR-05`)
- **Fase Asal:** Fase 8 (Pengajuan Refund)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/REFUND_RULES.md` §1, §3 & §4.A, `docs/SPEC.md` `BR-05`, `docs/STATE_TRANSITIONS.md` §1.2 & §3
- **Pertanyaan:** Bagaimana strategi pengujian `POST /orders/{order_id}/refund` pada batas **`7 hari` inklusif (`604.800` detik -> lewat batas `422 REFUND_WINDOW_EXPIRED`)**, status asal (`PAID`/`COMPLETED` vs `PROCESSING`), `orders.total == 0`, dan pembeda `409 REFUND_ALREADY_EXISTS` vs `409 INVALID_STATE_TRANSITION`?
- **Pilihan Strategi:**
  - **Opsi A — Pengajuan Valid & Lewat Hari Kasar** (`Ketajaman: 1/4` | `~4 TC` | `Layer: API`): Ajukan dari `PAID` (`201`), lewat `8 hari` (`422 REFUND_WINDOW_EXPIRED`), dan ajukan ulang saat `REFUND_REQUESTED` (`409 REFUND_ALREADY_EXISTS`).
    - *Kelebihan:* Ringkas.
    - *Kekurangan / Blind Spot:* Menggeser `8 hari` melewatkan batas *off-by-one* detik ke-`604.800` vs `604.801`.
  - **Opsi B — 3-Point BVA Detik `604.800s` vs `604.801s` + Status Asal (`PAID`/`COMPLETED` vs `PROCESSING`)** (`Ketajaman: 2/4` | `~8 TC` | `Layer: API`): Uji umur `604.799s` (`201`), **tepat `604.800s` (`7 hari 0 detik` -> wajib `201` karena inklusif!)**, dan `604.801s` (`7 hari + 1 detik` -> `422 REFUND_WINDOW_EXPIRED`); uji valid dari `COMPLETED` (`201`) dan ditolak dari `PROCESSING`/`DRAFT`/`PENDING_PAYMENT` (`409 INVALID_STATE_TRANSITION`).
    - *Kelebihan:* Sangat tajam pada batas detik inklusif `BR-05` dan blokir status `PROCESSING`.
    - *Kekurangan / Blind Spot:* Belum membedakan penolakan duplikat saat masih `REFUND_REQUESTED` (`409 REFUND_ALREADY_EXISTS`) vs setelah `REFUND_REJECTED` (`409 INVALID_STATE_TRANSITION`), serta order `Rp0`.
  - **Opsi C — 3-Point BVA + Finalitas `REFUND_REJECTED` + Order `Rp0` + On-Behalf Staf & BVA `reason`** (`Ketajaman: 3/4` | `~12 TC` | `Layer: API`): Seluruh Opsi B ditambah: pengajuan ulang setelah `REFUND_REJECTED` maupun `REFUNDED` ditolak `409 INVALID_STATE_TRANSITION` (status final `SPEC.md` §3); order `orders.total == 0` ditolak `422 VALIDATION_ERROR`; pengajuan on-behalf oleh `CS` & `ADMIN` mencatat `requested_by = staf` dengan `amount == orders.total` (setelah diskon); serta BVA `reason` (`""`, `"   "`, `1`, `1000`, `1001` char -> `422`).
    - *Kelebihan:* Menutup seluruh 15 baris matriks pengajuan di `REFUND_RULES.md` §4.A.
    - *Kekurangan / Blind Spot:* Belum menguji balapan paralel dua pengajuan refund bersamaan pada order yang sama.
  - **Opsi D — Parallel Duplicate Refund Request Contention** (`Ketajaman: 4/4` | `~14 TC` | `Layer: API`): Seluruh Opsi C ditambah tembakan paralel `CUSTOMER` dan `CS` mengajukan `POST /orders/{id}/refund` bersamaan pada `order_id` yang sama -> tepat `1` menang `201`, pasangannya `409` tanpa `500`, dijaga oleh row-lock `Order` + `uq_refunds_order_id`.
    - *Kelebihan:* Membuktikan integritas constraint satu-refund-per-order di bawah kondisi balapan.
    - *Kekurangan / Blind Spot:* Menambah 2 TC konkurensi & filter `GET /refunds`.

---

### Q19 — Decision Table Putusan Refund: Plafon `CS <= Rp500.000` (`BR-06`), `ADMIN` Tanpa Batas, & Segregation of Duties (`BR-23`)
- **Fase Asal:** Fase 8 (Keputusan Approve & Reject Refund)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/REFUND_RULES.md` §3 & §4.B, `docs/SPEC.md` `BR-06` & `BR-23`, `docs/BUG_INJECTION.md` (`BUG_CS_REFUND_LIMIT`)
- **Pertanyaan:** Bagaimana kita menyusun Decision Table & BVA untuk kombinasi **4 dimensi putusan refund** (`Role CUSTOMER/CS/ADMIN` × `Nominal <= 500.000 vs > 500.000` × `Aksi Approve vs Reject` × `SoD decided_by != requested_by`) beserta efek atomik pada saldo, kuota promo, dan status `payment_attempts`?
- **Pilihan Strategi:**
  - **Opsi A — Plafon CS & Eskalasi Admin Dasar** (`Ketajaman: 1/4` | `~4 TC` | `Layer: API`): `CS` approve `Rp100.000` (`200`); `CS` approve `Rp600.000` (`403 REFUND_LIMIT_EXCEEDED`) -> `ADMIN` approve (`200`); `CS` reject dengan alasan (`200`).
    - *Kelebihan:* Langsung menangkap `BUG_CS_REFUND_LIMIT`.
    - *Kekurangan / Blind Spot:* Melewatkan batas presisi `Rp500.000` vs `Rp500.001`, hak `CS` me-reject `> Rp500.000`, dan aturan SoD `BR-23`!
  - **Opsi B — 3-Point BVA `Rp500.000` vs `Rp500.001` + SoD Antar-CS (`BR-23`)** (`Ketajaman: 2/4` | `~8 TC` | `Layer: API`): Uji `CS` approve tepat `Rp500.000` (`200`) vs `Rp500.001` (`403 REFUND_LIMIT_EXCEEDED`), `CS` **reject** `Rp500.001` (`200` lolos!), `CS_1` ajukan refund lalu `CS_1` coba approve -> `403 FORBIDDEN` (`BR-23`), lalu `CS_2` approve -> `200`.
    - *Kelebihan:* Menutup batas Rupiah plafon CS dan SoD dasar antar dua akun CS.
    - *Kekurangan / Blind Spot:* Belum menguji bahwa **`ADMIN` pun terikat SoD `BR-23`**, larangan self-reject oleh pengaju, dan konsistensi `payment_attempts.status == PAID` pasca-refund (`BR-22`).
  - **Opsi C — Complete 14-Row Decision Table (`REFUND_RULES.md` §4.B) + Audit & Ledger/Promo/Attempt Integrity** (`Ketajaman: 3/4` | `~13 TC` | `Layer: API`): Seluruh Opsi B ditambah: `ADMIN_1` ajukan refund lalu `ADMIN_1` sendiri coba approve/reject -> **`403 FORBIDDEN` (`BR-23`)**; `CS_1` ajukan lalu `CS_1` coba **reject** -> `403 FORBIDDEN`; `CUSTOMER` coba approve/reject -> `403`; reject tanpa `reason` -> `422`; approve mengkredit `+orders.total` (`REFUND`), mengembalikan `promos.used -= 1`, menjaga `payment_attempts.status` asli tetap `PAID` (`BR-22`), dan menulis `AuditLog(REFUND_APPROVE/REJECT)`; serta putusan ulang pada refund final ditolak `409 INVALID_STATE_TRANSITION`.
    - *Kelebihan:* Mencakup 100% matriks keputusan dan seluruh efek samping lintas 5 tabel (`orders`, `refunds`, `wallets`/`wallet_ledger`, `promos`, `audit_logs`).
    - *Kekurangan / Blind Spot:* Membutuhkan seed produk/order bernilai tepat `Rp500.001` dan akun `ADMIN` kedua via `/test/seed`.
  - **Opsi D — Decision Table Lengkap + Parallel Double-Approve Contention** (`Ketajaman: 4/4` | `~15 TC` | `Layer: API`): Seluruh Opsi C ditambah tembakan paralel `CS_2` dan `ADMIN` meng-approve `refund_id` (`<= Rp500.000`) secara bersamaan -> tepat `1` menang `200`, `1` ditolak `409 INVALID_STATE_TRANSITION`, saldo hanya dikredit **tepat 1x**, `promos.used` hanya dikurangi **tepat 1x**, dan `GET /test/invariants` hijau.
    - *Kelebihan:* Membuktikan anti-*double-refund credit* di bawah eksekusi paralel.
    - *Kekurangan / Blind Spot:* Menambah skenario balapan paralel multi-staf.

---

### Q20 — Matriks Otorisasi (RBAC) & Anti-IDOR (`BR-07`) Lintas `49` Endpoint
- **Fase Asal:** Fase 9 (RBAC Lintas Sistem & Anti-IDOR)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/AUTHZ_MATRIX.md` §1–2 (`49` endpoint), `docs/SPEC.md` §2 & `BR-07`, `docs/BUG_INJECTION.md` (`BUG_IDOR_ORDER`)
- **Pertanyaan:** Bagaimana cakupan pengujian matriks akses `Anonim`, `CUSTOMER (Sendiri)`, `CUSTOMER (Orang Lain)`, `CS`, dan `ADMIN` di seluruh `49` endpoint backend?
- **Pilihan Strategi:**
  - **Opsi A — Sampel Per Grup Rute** (`Ketajaman: 1/4` | `~6 TC` | `Layer: API`): Uji 1 rute `/admin/*`, 1 rute `/wallet/*`, 1 rute tanpa token (`401`), dan `CUSTOMER A` ke `GET /orders/{id_B}` (`404 NOT_FOUND`).
    - *Kelebihan:* Cepat dan menangkap `BUG_IDOR_ORDER` pada `GET /orders/{id}`.
    - *Kekurangan / Blind Spot:* Endpoint mutasi order/invoice/refund lain yang lupa cek kepemilikan bisa lolos.
  - **Opsi B — Seluruh Endpoint Anti-IDOR (`Order`, `Invoice`, `Refund`) + Sampel RBAC Role** (`Ketajaman: 2/4` | `~14 TC` | `Layer: API`): Uji `CUSTOMER A` terhadap **seluruh 9 endpoint by-ID milik `CUSTOMER B`** (`GET/submit/apply-promo/DELETE promo/pay/cancel/invoice/refund` order B + `GET /refunds/{id_B}` -> semuanya wajib `404 NOT_FOUND`), filter koleksi `?customer_id=<id_B>` (-> `403 FORBIDDEN`), serta sampel akses silang `CS` dan `ADMIN`.
    - *Kelebihan:* Menutup seluruh permukaan serangan IDOR antar-pelanggan.
    - *Kekurangan / Blind Spot:* Belum memverifikasi seluruh `49` endpoint secara sistematis dalam satu tabel deklaratif.
  - **Opsi C — Data-Driven Full `AUTHZ_MATRIX` (`41` Business Endpoints + `8` `/test/*` Secret Guard)** (`Ketajaman: 3/4` | `~18 TC data-driven (~145 assertions)` | `Layer: API`): Jalankan tabel deklaratif `AUTHZ_MATRIX.md` secara *parameterized* untuk `Anonim` (`401`), `CUSTOMER (Other)` (`403`/`404`), `CS`, dan `ADMIN`, ditambah ke-8 endpoint `/test/*` tanpa/salah `X-Test-Secret` (-> wajib `404 NOT_FOUND`).
    - *Kelebihan:* Kode test sangat bersih (1 tabel deklaratif), cepat (~2 detik), namun mengaudit `100%` endpoint aplikasi.
    - *Kekurangan / Blind Spot:* Belum menyapu perilaku akun `SUSPENDED` di seluruh grup endpoint.
  - **Opsi D — Full `AUTHZ_MATRIX` + Mid-Session `SUSPENDED` Kill-Switch Sweep** (`Ketajaman: 4/4` | `~22 TC data-driven` | `Layer: API`): Seluruh Opsi C ditambah pembuktian bahwa JWT aktif milik `CUSTOMER`, `CS`, atau `ADMIN` yang baru diubah `status = "SUSPENDED"` langsung ditolak `403 FORBIDDEN` di seluruh kelompok endpoint tanpa menunggu access token 15 menit habis.
    - *Kelebihan:* Membuktikan pencabutan hak akses real-time pada setiap request terautentikasi.
    - *Kekurangan / Blind Spot:* Memakai akun fixture terdedikasi agar suspend tidak mengganggu worker lain.

---

### Q21 — Manajemen User Admin (`ADR-013`), Direktori Pelanggan CS, & Imutabilitas Audit Log (`BR-10`)
- **Fase Asal:** Fase 9 (Admin, Direktori CS, & Audit Log)
- **Klasifikasi:** `OPTIONAL`
- **Acuan Dokumen:** `docs/ADMIN_RULES.md`, `docs/DECISIONS.md` (`ADR-013`), `docs/BUSINESS_RULES.md` (`BR-10`, `IMP-04`, `IMP-05`), `docs/API_CATALOG.md` §9
- **Pertanyaan:** Seberapa dalam pengujian `GET /customers`, `GET/PATCH /admin/users`, dan `GET /admin/audit-logs`?
- **Pilihan Strategi:**
  - **Opsi A — Direktori, Suspend User, & Baca Audit Dasar** (`Ketajaman: 1/4` | `~3 TC` | `Layer: API`): `CS` baca `GET /customers` (`200`), `ADMIN` suspend user (`200`), dan `ADMIN` baca `GET /admin/audit-logs` (`200`).
    - *Kelebihan:* Ringkas.
    - *Kekurangan / Blind Spot:* Melewatkan anti-self-demotion/self-suspension `ADMIN` (`IMP-05`) dan reset lockout saat re-aktivasi (`IMP-04`).
  - **Opsi B — Anti-Self-Lockout Admin + Reset Lockout Re-Aktivasi + Filter Audit** (`Ketajaman: 2/4` | `~7 TC` | `Layer: API`): `ADMIN` mencoba mengubah role atau men-`SUSPENDED` dirinya sendiri -> `403 FORBIDDEN` (`IMP-05`), namun boleh mengubah `ADMIN` kedua; men-`SUSPENDED` user mencabut refresh tokennya, dan mengaktifkannya kembali (`SUSPENDED -> ACTIVE`) mereset `failed_login_count = 0` & `locked_until = null` (`IMP-04`); `GET /customers` hanya memuat role `CUSTOMER`.
    - *Kelebihan:* Menutup aturan `ADR-013` dengan tajam.
    - *Kekurangan / Blind Spot:* Belum menguji *no-op* `PATCH` (nilai sama tidak menulis spam `USER_UPDATE` audit) dan kelengkapan redaksi secret di payload audit.
  - **Opsi C — No-Op Patch Audit Hygiene + Full Audit Filter & Secret Redaction** (`Ketajaman: 3/4` | `~10 TC` | `Layer: API`): Seluruh Opsi B ditambah: `PATCH /admin/users/{id}` dengan nilai `role`/`status` yang tidak berubah tidak menambah duplikat `USER_UPDATE` di `audit_logs` (`ADR-013`), filter `actor_id`, `action`, `entity_type`, `entity_id`, `date_from..date_to` (`date_from > date_to` -> `422`), serta verifikasi `password_hash`/token tidak pernah bocor di `GET /admin/users` maupun `before_payload`/`after_payload` `audit_logs`.
    - *Kelebihan:* Membuktikan kualitas forensik dan kebersihan data sensitif pada modul Admin.
    - *Kekurangan / Blind Spot:* Belum menguji efek perubahan role dinamis `CUSTOMER -> CS` terhadap akses wallet.
  - **Opsi D — Audit Pagination BVA + Dynamic Role Promotion (`CUSTOMER -> CS`) Behaviour** (`Ketajaman: 4/4` | `~12 TC` | `Layer: API`): Seluruh Opsi C ditambah BVA paginasi `audit-logs` dan skenario promosi `CUSTOMER -> CS`: user tersebut langsung kehilangan akses `/me/wallet` (`403 FORBIDDEN`) dan langsung berhak mengakses `/customers` (`200`).
    - *Kelebihan:* Menguji transisi hak akses dinamis lintas role secara menyeluruh.
    - *Kekurangan / Blind Spot:* Menambah 2 TC promosi role & paginasi audit.

---

### Q22 — Isolasi Fixture (`/test/reset` + `/test/seed`), `/test/invariants`, & `Mutation-Proof` CI (`8/8 BUG_*`)
- **Fase Asal:** Fase 10–11 (Test Hooks & Bug Injection)
- **Klasifikasi:** `OPTIONAL`
- **Acuan Dokumen:** `docs/TEST_HOOKS.md`, `docs/BUG_INJECTION.md`, `docs/DECISIONS.md` (`ADR-015`, `ADR-016`)
- **Pertanyaan:** Bagaimana arsitektur pemakaian `/test/*` hooks dan bagaimana pembuktian `mutation-proof` terhadap ke-8 flag `BUG_*` (`BUG_DOUBLE_CHARGE`, `BUG_NEGATIVE_BALANCE`, `BUG_PROMO_EXPIRED_OK`, `BUG_IDOR_ORDER`, `BUG_CS_REFUND_LIMIT`, `BUG_WRONG_ROUNDING`, `BUG_SLOW_CATALOG`, `BUG_STATE_SKIP`) dijalankan?
- **Pilihan Strategi:**
  - **Opsi A — Global Reset di Awal Suite** (`Ketajaman: 1/4` | `~2 TC meta` | `Layer: API / CI`): Panggil `/test/reset` sekali di `globalSetup`.
    - *Kelebihan:* Cepat.
    - *Kekurangan / Blind Spot:* Rawan polusi offset `/test/clock` antar-test dan belum ada bukti otomatis `8/8` bug tertangkap.
  - **Opsi B — Isolated `/test/seed` + Teardown Clock/Mode Reset + Final Invariant Gate** (`Ketajaman: 2/4` | `~4 TC meta` | `Layer: API / CI`): Setiap test men-seed data terisolasi via `/test/seed`, mereset `clock=0` & `payment-mode=success` di `afterEach`, dan memverifikasi `GET /test/invariants` -> `ok: true`.
    - *Kelebihan:* Deterministik dan bebas *flaky*.
    - *Kekurangan / Blind Spot:* Belum memiliki job otomatis yang menyalakan ke-8 flag `BUG_*` di CI.
  - **Opsi C — Deterministic Isolation + Automated CI `mutation-proof` Gate (`8/8 Killed`)** (`Ketajaman: 3/4` | `~10 TC meta/CI` | `Layer: API + k6 + CI`): Seluruh Opsi B ditambah job CI `mutation-proof` yang mengaktifkan masing-masing dari `8` flag `BUG_*` satu per satu (`7` flag bisnis diverifikasi merah oleh Playwright API/E2E suite, dan `BUG_SLOW_CATALOG` diverifikasi merah oleh threshold `p95` `k6` / latency gate), lalu memastikan `8/8` tertangkap!
    - *Kelebihan:* Bukti kualitas otomasi paling konkret sesuai Blueprint Bagian 8.
    - *Kekurangan / Blind Spot:* Menambah ~2 menit pada workflow CI `main`/`nightly`.
  - **Opsi D — Full Suite Re-Run per Mutant + Automated Mutation Kill Matrix Report** (`Ketajaman: 4/4` | `~12 TC meta/CI` | `Layer: API + E2E + k6 + CI`): Seluruh Opsi C ditambah verifikasi kontrak `/test/reset` (mempertahankan `Base Env` `BUG_*` sambil menghapus runtime override `ADR-016`), BVA `/test/clock`, serta generator laporan otomatis tabel `Flag BUG_* -> Daftar TC Penangkap -> Output Assertion` untuk `docs/RTM.md` Bagian 3.
    - *Kelebihan:* Menghasilkan laporan matriks mutasi yang terverifikasi mesin untuk portofolio GitHub.
    - *Kekurangan / Blind Spot:* Dijalankan pada Tier-2 (`main.yml`) / Tier-3 (`nightly.yml`) agar PR tetap cepat.

---

### Q23 — Cakupan Playwright E2E UI: Multi-Role `storageState`, `forbidden-page-view` (`403`), & Regresi `LSN-005`
- **Fase Asal:** Fase 12 (Frontend Next.js 15 + BFF `httpOnly`)
- **Klasifikasi:** `MANDATORY`
- **Acuan Dokumen:** `docs/UI_FLOWS.md`, `docs/UI_TESTIDS.md`, `docs/UI_INVENTORY.md`, `docs/LESSONS.md` (`LSN-005`)
- **Pertanyaan:** Seberapa komprehensif skenario Playwright Browser E2E (`tests/e2e/`) yang dibangun di atas lapisan API test?
- **Pilihan Strategi:**
  - **Opsi A — Smoke E2E Ringkas 3 Role** (`Ketajaman: 1/4` | `~6 TC` | `Layer: E2E`): Customer topup -> beli -> bayar -> buka invoice; CS lihat order; Admin lihat produk & audit; 1 cek halaman `403` (`forbidden-page-view`).
    - *Kelebihan:* Sangat cepat di PR.
    - *Kekurangan / Blind Spot:* Tidak menguji alur promo/lockout di UI, eskalasi refund CS->Admin, maupun regresi ganti role satu tab (`LSN-005`).
  - **Opsi B — Critical Journeys per Role + POM + `storageState` (`~12 TC`)** (`Ketajaman: 2/4` | `~12 TC` | `Layer: E2E`): POM berbasis `data-testid` resmi `UI_TESTIDS.md` & `storageState` 3 role: beli + invoice iframe, promo valid & error `PROMO_EXPIRED`/`PROMO_MIN_SPEND`, saldo kurang (`INSUFFICIENT_BALANCE`), CS cari customer & buat order on-behalf + majukan `PROCESSING -> COMPLETED`, refund Customer -> CS approve `<= 500rb` & ditolak `> 500rb` -> Admin approve, Admin buat produk/promo & inspeksi JSON `audit-logs`, serta halaman `403` (`forbidden-page-view`).
    - *Kelebihan:* Mencakup seluruh alur bisnis utama lintas 3 role tanpa menduplikasi BVA mikro.
    - *Kekurangan / Blind Spot:* Belum menguji lockout `5x` di UI, rotasi cookie BFF & regresi `LSN-005`, matriks menu Navbar semua role, mobile viewport, dan `axe-core`.
  - **Opsi C — Full Blueprint 16 Flows + Sequential Role-Switch (`LSN-005`) + Mobile (`~18 TC`)** (`Ketajaman: 3/4` | `~18 TC` | `Layer: E2E`): Seluruh Opsi B ditambah: regresi eksplisit `LSN-005` (`CS/ADMIN` di `/cs/customers` -> klik `nav-logout-button` -> login `CUSTOMER` di tab yang sama -> wajib mendarat di `/catalog`, bukan `forbidden-page-view`!), lockout `5x` menampilkan `login-error-code` `AUTH_LOCKED`, ganti password via `password-modal-dialog` & pembersihan sesi setelah logout, anti-IDOR `CUSTOMER` buka `/orders/<id_orang_lain>` (`404`), order expire setelah geser `/test/clock` `+901s`, matriks RBAC Navbar & URL `16` rute, paginasi/filter/sort katalog, serta alur beli responsif mobile.
    - *Kelebihan:* Mencakup seluruh daftar Blueprint Bagian 7.1 ditambah pelajaran regresi nyata `LSN-005`.
    - *Kekurangan / Blind Spot:* Belum menyertakan audit aksesibilitas otomatis `axe-core` dan visual snapshot ter-masking.
  - **Opsi D — Full Blueprint + Masked Visual Snapshot & `@axe-core/playwright` Accessibility (`~24 TC`)** (`Ketajaman: 4/4` | `~24 TC` | `Layer: E2E`): Seluruh Opsi C ditambah pemeriksaan aksesibilitas otomatis `@axe-core/playwright` pada halaman utama (`/login`, `/catalog`, `/wallet`, `/orders/[id]`, `/cs/refunds`, `/admin/products`) serta snapshot visual terbatas pada `/catalog` dan dokumen HTML Invoice dengan *masking* field dinamis (`UUID`, timestamp, nomor `NB-YYYYMM-XXXXXX`).
    - *Kelebihan:* Portofolio Playwright TypeScript terlengkap (Functional + Multi-Role RBAC + BFF Session + Mobile + A11y + Visual).
    - *Kekurangan / Blind Spot:* Baseline visual dikunci di Linux container CI agar bebas selisih font antar-OS.

---

### Q24 — Performance Testing (`k6`), Before/After `BUG_SLOW_CATALOG`, & Guard Environment (`APP_ENV=demo|production`)
- **Fase Asal:** Fase 13 (Seed, Hardening Environment, & Performance)
- **Klasifikasi:** `OPTIONAL`
- **Acuan Dokumen:** `docs/DEPLOYMENT.md`, `docs/BUG_INJECTION.md` (`BUG_SLOW_CATALOG`), `docs/DECISIONS.md` (`ADR-018`)
- **Pertanyaan:** Seberapa komprehensif skenario `k6` dan verifikasi pengamanan environment (`APP_ENV=demo|production` + idempotensi `scripts/seed.py`) yang kita bangun?
- **Pilihan Strategi:**
  - **Opsi A — k6 Smoke Saja** (`Ketajaman: 1/4` | `~1 skrip k6 + 2 TC` | `Layer: k6 + API`): Skrip `k6 smoke` (`1 VU, 30s`, `p95 < 800ms`) dan verifikasi idempotensi `seed_demo_dataset()`.
    - *Kelebihan:* Sangat ringan untuk PR.
    - *Kekurangan / Blind Spot:* Tidak ada cerita perbandingan performa *before/after* maupun uji beban multi-VU.
  - **Opsi B — k6 Smoke + User Journey Load + `concurrency-pay` + Guard `APP_ENV`** (`Ketajaman: 2/4` | `~3 skrip k6 + 3 TC` | `Layer: k6 + API/Unit`): Skrip `smoke`, `load` (journey login -> katalog -> buat order -> bayar, `p95 < 500ms`), `concurrency-pay`, serta bukti unit/integrasi bahwa `APP_ENV in {"production", "demo"}` memaksa `/test/*` -> `404` dan seluruh `BUG_*` -> `False`.
    - *Kelebihan:* Seimbang dan membuktikan keamanan konfigurasi staging/produksi.
    - *Kekurangan / Blind Spot:* Belum memiliki skenario `spike`/`stress` dan laporan investigasi `docs/PERFORMANCE.md`.
  - **Opsi C — Complete k6 Suite (`smoke`, `load`, `spike`, `concurrency-pay`) + `docs/PERFORMANCE.md`** (`Ketajaman: 3/4` | `~4 skrip k6 + 4 TC` | `Layer: k6 + API/Unit`): Seluruh Opsi B ditambah `spike` test, pemakaian `SharedArray` & `setup()`/`teardown()` (cek `GET /test/invariants` pasca-beban), serta laporan metrik di `docs/PERFORMANCE.md`.
    - *Kelebihan:* Menyatukan uji performa dengan pemeriksaan invarian integritas finansial pasca-beban.
    - *Kekurangan / Blind Spot:* Belum mendokumentasikan eksperimen komparatif `BUG_SLOW_CATALOG` (`ON` vs `OFF`).
  - **Opsi D — Full k6 (`+ stress & soak`) + Before/After `BUG_SLOW_CATALOG` Benchmark Story** (`Ketajaman: 4/4` | `~5 skrip k6 + 5 TC` | `Layer: k6 + API/Unit`): Seluruh Opsi C ditambah profil `stress`/`soak` (nightly/manual) serta eksperimen kuantitatif terukur di `docs/PERFORMANCE.md` yang membandingkan `p50/p95/p99` & RPS `GET /products` saat `BUG_SLOW_CATALOG=true` (non-sargable + N+1 -> threshold `p95` gagal merah!) vs `BUG_SLOW_CATALOG=false` (memakai composite index `ix_products_category_active` -> lulus jauh di bawah threshold).
    - *Kelebihan:* Mewujudkan rekomendasi utama Blueprint Bagian 7.3 (*"Satu cerita perbaikan performa dengan angka sebelum/sesudah lebih bernilai daripada seratus skrip k6"*) sekaligus menangkap mutan ke-8 `BUG_SLOW_CATALOG`!
    - *Kekurangan / Blind Spot:* Profil `soak` dijalankan pada jadwal `nightly`/manual, bukan di setiap PR.
