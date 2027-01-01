# Engineering Track Record, Findings, & Rule Capture Log (`docs/LESSONS.md`)

Dokumen ini adalah catatan sejarah rekayasa (*engineering track record*) proyek **NusaBill**. Setiap temuan selama pengembangan—baik bug fungsional saat *smoke test*, kendala integrasi database/build container, celah spesifikasi, maupun koreksi disiplin kerja—dicatat secara transparan mulai dari **temuannya apa**, **akar masalahnya**, **perbaikan konkret beserta bukti verifikasinya**, hingga **aturan pencegahan** agar kualitas sistem terus meningkat dari fase ke fase.

---

## Ringkasan Indeks Temuan & Perbaikan

| ID | Tanggal | Fase / Konteks | Kategori | Ringkasan Temuan | Ringkasan Perbaikan & Bukti |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [`LSN-001`](#lsn-001-penambahan-endpoint-di-luar-scope-fase-tanpa-persetujuan-di-awal-get-refundsid) | 2026-12-14 | Fase 8 (Refund) | Scope Governance | Endpoint `GET /refunds/{id}` ditambahkan sebelum diajukan pada rencana awal | Diaudit terhadap `BR-07`, disahkan di `ADR-012`, & aturan *Audit Scope Ketat* dikunci di `AGENTS.md` |
| [`LSN-002`](#lsn-002-melompat-menulis-kode-fase-baru-tanpa-ringkasan-ulang-pemetaan-bradr--klarifikasi-ambiguitas) | 2026-12-14 | Fase 9 (Admin) | Workflow Governance | Coding dimulai di sesi baru tanpa rencana ulang & 3 detail diputuskan sepihak | Diaudit penuh, disahkan di `ADR-013`, & *Checklist Awal Fase* 6-butir dikunci di `docs/WORKFLOW.md` |
| [`LSN-003`](#lsn-003-melaporkan-daftar-masalahambiguitas-tanpa-evaluasi-kritis--rekomendasi-terbaik) | 2026-12-14 | Audit Fase 1–9 | Engineering Review | Temuan audit dilaporkan sebagai daftar pertanyaan tanpa analisis opsi & rekomendasi | Seluruh temuan dilengkapi evaluasi trade-off + rekomendasi terbaik; dikunci di `AGENTS.md` #4 |
| [`LSN-004`](#lsn-004-perubahan-docsspecmd-wajib-memiliki-jejak-adr-eksplisit--larangan-klaim-absolut-tanpa-bukti-output) | 2026-12-15 | Audit Fase 0–9 | Spec Traceability | Revisi redaksi `SPEC.md` & kode `INTERNAL_ERROR: 500` belum punya ADR khusus | Dicatat resmi sebagai `ADR-014` di `docs/DECISIONS.md` & standar bukti output nyata diterapkan |
| [`LSN-005`](#lsn-005-polusi-query-next-saat-pergantian-role-berurutan-logout---login-beda-role-di-satu-tab-browser) | 2026-12-15 | Fase 12 (Frontend Smoke Test) | Bug Auth / RBAC UI | `Admin/CS -> Logout -> Login Customer` menjatuhkan Customer ke halaman `403` | Guard `loggingOut` di `AuthProvider.tsx` + `resolvePostLoginTarget` di `format.ts` + 4 test regresi hijau |
| [`LSN-006`](#lsn-006-bentrok-manifest-next-saat-menjalankan-next-build-di-atas-container-next-dev-aktif--kebersihan-tsbuildinfo) | 2026-12-15 | Fase 12 (Frontend Build) | Build & Git Hygiene | `next build` paralel dengan watcher `next dev` gagal pada manifest `/_not-found` & menyisakan `tsconfig.tsbuildinfo` | Isolasi `.next` sebelum `next build` (`21/21` halaman lulus) + entri `*.tsbuildinfo` di `.gitignore` |
| [`LSN-007`](#lsn-007-interaksi-trigger-append-only--constraint-postgresql-terhadap-testreset-dan-bug-injection) | 2026-12-15 | Fase 10 & Fase 11 | DB Integrity & Testability | Trigger append-only menolak `DELETE` saat reset, & constraint `UNIQUE`/`CHECK` menahan simulasi bug finansial | `TRUNCATE ... RESTART IDENTITY CASCADE` (`ADR-015`) & simulasi bug tanpa melemahkan skema DB (`ADR-016`) |
| [`LSN-008`](#lsn-008-duplikasi-literal-sku-pada-seeder-order-demo-memicu-keyerror-terhadap-katalog-sumber) | 2026-12-16 | Fase 13 (Demo Seed) | Single-Source Data | Hardcode string SKU `DATA-BULANAN-15GB` di `DEMO_ORDER_SKUS` gagal `KeyError` pada `pytest` | Referensi langsung `tuple(item["sku"] for item in SEED_PRODUCTS)` & lulus `82 passed` |
| [`LSN-009`](#lsn-009-drift-konstanta-akibat-mengandalkan-ringkasan-konteks-otomatis-tanpa-membaca-ulang-docsspecmd) | 2026-12-30 | Fase 14 -> Tahap B | Spec Governance | 8 dokumen Fase 14 pasca-truncation menyalin konstanta ringkasan sesi yang selisih dari `docs/SPEC.md` | Dihentikan sebelum menulis `TEST_CASES.md`, diaudit & diselaraskan penuh ke `SPEC.md` + kode aktual |
| [`LSN-010`](#lsn-010-fuzzing-openapi-schemathesis-menangkap-crash-500-karakter-nul-0x00-pada-postgresql-textjsonb) | 2026-12-31 | Tahap B (`Fase B4-1` / `TC-SYS-014`) | Real Bug Caught by Fuzzing | String JSON/query berisi karakter NUL (`\u0000` / `%00`) memicu `500 INTERNAL_ERROR` (`psycopg.DataError`) | `NulByteGuardMiddleware` ASGI (`422 VALIDATION_ERROR`), test regresi `pytest` + Playwright, & `300` fuzz cases lulus |

---

## LSN-001: Penambahan Endpoint di Luar Scope Fase Tanpa Persetujuan di Awal (`GET /refunds/{id}`)
- **Tanggal:** 2026-12-14
- **Fase / Konteks:** Fase 8 — Invoice dan Refund
- **Temuan (Kejadian):** Pada implementasi Fase 8, agent menambahkan endpoint pembacaan detail satuan `GET /refunds/{refund_id}` di `backend/app/api/refunds.py` tanpa mengusulkannya terlebih dahulu pada rencana awal Fase 8.
- **Akar Masalah:** Agent mencampuradukkan inisiatif "melengkapi pola REST (`GET /resource/{id}`)" dengan scope yang sudah disetujui, sehingga langsung mengeksekusi tambahan endpoint alih-alih mengajukannya sebagai usulan.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:** Endpoint `GET /refunds/{refund_id}` diaudit terhadap aturan isolasi kepemilikan `BR-07` (`404 NOT_FOUND` untuk customer lain), diajukan secara transparan kepada pemilik proyek dengan opsi evaluasi, disetujui dan dikunci dalam `ADR-012` (`docs/DECISIONS.md`), serta aturan larangan penambahan fitur/endpoint tanpa izin dikunci di `AGENTS.md` Konvensi Wajib.
- **Aturan Baru:** *"Jangan menambah fitur, endpoint, kolom, tabel, atau dependensi di luar scope fase tanpa persetujuan saya (mengusulkan boleh, mengeksekusi tidak)."*
- **Cara Mencegah:** Pada Checklist Awal Fase (`docs/WORKFLOW.md` Bagian 2), bandingkan rencana endpoint satu per satu terhadap spesifikasi fase; setiap usulan tambahan wajib dipisahkan dan menunggu persetujuan eksplisit (terbukti dipatuhi saat mengusulkan `GET /test/bugs` di Fase 11 dan modal ganti password di Fase 12).

---

## LSN-002: Melompat Menulis Kode Fase Baru Tanpa Ringkasan Ulang, Pemetaan BR/ADR, & Klarifikasi Ambiguitas
- **Tanggal:** 2026-12-14
- **Fase / Konteks:** Fase 9 — Admin dan Audit Log
- **Temuan (Kejadian):** Saat pemilik proyek mengirim perintah `"lanjutkan fase 9"` pada sesi baru, agent langsung menulis kode Fase 9 tanpa menampilkan ulang rencana final + evaluasi kritis per poin di sesi tersebut, serta memutuskan sendiri 3 detail perilaku (*no-op* `PATCH` terhadap `audit_logs`, reset lockout saat re-aktivasi `SUSPENDED -> ACTIVE`, dan filter opsional `q`/`entity_type`/`entity_id`).
- **Akar Masalah:** Agent menganggap ringkasan pada akhir sesi sebelumnya sudah menggantikan protokol awal fase, dan mengambil asumsi teknis secara diam-diam saat menulis service.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:** Ketiga detail perilaku dipaparkan lengkap beserta analisis trade-off kepada pemilik proyek, disetujui dan didokumentasikan resmi pada `ADR-013` (`docs/DECISIONS.md`) serta `docs/ADMIN_RULES.md`, dan Checklist Awal Fase 6-butir dibuat di `docs/WORKFLOW.md` Bagian 2.
- **Aturan Baru:** Ditegaskan pada `AGENTS.md` Cara Kerja #1, #4, dan #7: sebelum menulis kode fase baru, wajib membaca dokumen acuan, menyebut `BR`/`ADR` relevan, menampilkan evaluasi kritis untuk **setiap poin** fase, menanyakan setiap ambiguitas, dan menunggu persetujuan eksplisit.
- **Cara Mencegah:** Sebelum memanggil `write_file`/`edit_file` pertama pada fase baru, pastikan jawaban seluruh ambiguitas **dan** persetujuan rencana tertulis dari pemilik proyek sudah ada di percakapan saat ini.

---

## LSN-003: Melaporkan Daftar Masalah/Ambiguitas Tanpa Evaluasi Kritis & Rekomendasi Terbaik
- **Tanggal:** 2026-12-14
- **Fase / Konteks:** Audit Kepatuhan Silang Fase 1–9
- **Temuan (Kejadian):** Saat melaporkan temuan audit silang Fase 1–9 dan detail ambiguitas Fase 9, laporan awal hanya menyajikan daftar isu dan pertanyaan netral ("dipertahankan atau dihapus?") tanpa memberikan evaluasi kritis maupun rekomendasi terbaik.
- **Akar Masalah:** Agent berhenti pada tahap *issue reporting* dan menyerahkan beban analisis trade-off kepada pemilik proyek, tidak menjalankan peran senior engineer sesuai `AGENTS.md`.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:** Seluruh temuan disusun ulang dengan analisis dampak (integritas data, keamanan, konsistensi kontrak API, *testability* QA) dan rekomendasi konkret yang kemudian disetujui pemilik proyek; aturan dikunci permanen pada `AGENTS.md` Cara Kerja #4 dan `docs/WORKFLOW.md` Bagian 2 Butir 4.
- **Aturan Baru:** Setiap kali menemukan ambiguitas atau masalah, wajib menyajikan **2–3 opsi** dengan evaluasi kritis masing-masing beserta **1 rekomendasi terbaik**, lalu meminta keputusan.
- **Cara Mencegah:** Gunakan pengecekan wajib sebelum mengirim pertanyaan ke pemilik proyek: pastikan setiap pertanyaan memiliki minimal 2 opsi ter-evaluasi dan label `(Recommended)` yang beralasan teknis kuat.

---

## LSN-004: Perubahan `docs/SPEC.md` Wajib Memiliki Jejak ADR Eksplisit & Larangan Klaim Absolut Tanpa Bukti Output
- **Tanggal:** 2026-12-15
- **Fase / Konteks:** Audit Kepatuhan & Penguncian Aturan Fase 0–9
- **Temuan (Kejadian):** Audit kepatuhan menemukan bahwa: (1) handler fallback HTTP `500` di `backend/app/core/errors.py` mengembalikan kode `INTERNAL_ERROR` yang belum tercatat di `docs/SPEC.md` Bagian 7; (2) penyelarasan kalimat hak `reject` refund CS di `docs/SPEC.md` Bagian 2 memerlukan ADR khusus; dan (3) laporan audit sempat menggunakan klaim absolut tanpa rincian output perintah.
- **Akar Masalah:** Penyelarasan redaksi pada dokumen spesifikasi diperlakukan seperti suntingan dokumentasi biasa, dan ringkasan hasil pemeriksaan ditulis dengan bahasa kualitatif.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:** Atas persetujuan pemilik proyek, `INTERNAL_ERROR: 500` ditambahkan ke `docs/SPEC.md` Bagian 7, seluruh penyelarasan spesifikasi dikunci dalam `ADR-014` (`docs/DECISIONS.md`), dan seluruh laporan tugas berikutnya selalu menyertakan perintah pemeriksaan beserta angka output nyata (`78 passed`, `79 passed`, durasi aktual).
- **Aturan Baru:** `docs/SPEC.md` hanya boleh diubah atas persetujuan eksplisit di percakapan saat ini dengan pencatatan ADR baru (`AGENTS.md` #8), dan dilarang menulis klaim absolut (*"sempurna"*, *"0 selisih"*, *"100%"*) tanpa bukti perintah dan output nyata (`AGENTS.md` #5).
- **Cara Mencegah:** Setiap perubahan pada `docs/SPEC.md` wajib berpasangan dengan `ADR-XXX` baru pada commit yang sama; setiap klaim kelulusan test/build wajib mencantumkan baris perintah dan hasil keluarannya.

---

## LSN-005: Polusi Query `?next=` Saat Pergantian Role Berurutan (`Logout -> Login Beda Role`) di Satu Tab Browser
- **Tanggal:** 2026-12-15
- **Fase / Konteks:** Fase 12 — Frontend Next.js (Ditemukan saat Manual Smoke Testing oleh Pemilik Proyek)
- **Temuan (Kejadian):** Saat uji manual di `http://localhost:3000`, login sebagai `ADMIN` dan `CS` berhasil normal, namun setelah klik `Logout` dari akun `CS`/`ADMIN` lalu login menggunakan akun `CUSTOMER` di tab browser yang sama, pengguna langsung mendarat di halaman **`403 FORBIDDEN`**.
- **Akar Masalah:**
  1. Saat tombol `Logout` di `frontend/src/components/AppShell.tsx` diklik pada halaman `/cs/customers` (atau `/admin/products`), pemanggilan `setUser(null)` di `AuthProvider.tsx` memicu *re-render* sesaat ketika `RoleGuard` halaman lama masih ter-*mount*, sehingga `useEffect` pada `RoleGuard` menimpa URL menjadi `/login?next=%2Fcs%2Fcustomers`.
  2. Halaman `frontend/src/app/login/page.tsx` langsung me-redirect pengguna yang baru login ke parameter `next` tanpa memvalidasi apakah role baru (`CUSTOMER`) berhak mengakses `/cs/customers`.
  3. Skrip verifikasi otomatis awal membuat 3 instance `httpx.Client` terpisah untuk tiap role, sehingga tidak menguji transisi *sequential role-switching* dalam satu tab/sesi yang sama.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:**
  1. Menambahkan state `loggingOut` pada `frontend/src/components/AuthProvider.tsx` agar aksi `Logout` selalu mengarahkan bersih ke `/login` tanpa menempelkan `?next=<path_lama>`.
  2. Menambahkan fungsi `isPathAllowedForRole(pathname, role)` dan `resolvePostLoginTarget(nextParam, role)` di `frontend/src/lib/format.ts` (dipakai oleh `frontend/src/app/login/page.tsx`) sehingga parameter `?next=` milik role lain otomatis diabaikan dan diarahkan ke beranda default role (`/catalog`, `/cs/customers`, atau `/admin/products`), sementara navigasi URL terlarang secara langsung saat sudah login tetap menampilkan halaman `403 FORBIDDEN` eksplisit di tempat.
  3. Menambahkan 4 unit test regresi di `frontend/tests/post-login-routing.test.mjs` (`node --experimental-strip-types --test`: **`4 pass, 0 fail`**), memverifikasi simulasi pergantian 3 role berurutan dalam 1 client (`SEQUENTIAL_SINGLE_TAB_ROLE_SWITCH_VERIFIED_OK`), dan dikonfirmasi lulus *manual smoke testing* oleh pemilik proyek.
- **Aturan Baru:** Ditambahkan ke Checklist Akhir Fase di `docs/WORKFLOW.md` Bagian 4: setiap fitur UI/autentikasi multi-role wajib diuji dengan skenario pergantian role berurutan dalam satu sesi/tab (`Role A -> Logout -> Role B`) tanpa polusi state atau parameter URL redirect.
- **Cara Mencegah:** Selalu pisahkan alur *intentional logout* dari *unauthenticated direct access* pada guard halaman, validasi setiap parameter redirect pasca-login terhadap matriks RBAC role aktif, dan pertahankan regression test `post-login-routing.test.mjs`.

---

## LSN-006: Bentrok Manifest `.next` Saat Menjalankan `next build` di Atas Container `next dev` Aktif & Kebersihan `*.tsbuildinfo`
- **Tanggal:** 2026-12-15
- **Fase / Konteks:** Fase 12 — Verifikasi Production Build Frontend Next.js di Docker Compose
- **Temuan (Kejadian):**
  1. Saat menjalankan `docker compose exec -T frontend npm run build` ketika proses utama container `nusabill-frontend` (`next dev`) sedang aktif memantau volume `/app/.next`, kompilasi TypeScript berhasil namun tahap pengumpulan manifest gagal dengan `Error: Invariant: no direct app page entry found for /_not-found`.
  2. Eksekusi `tsc` dan `next build` di dalam container dengan bind-mount `./frontend:/app` menghasilkan file cache inkremental `frontend/tsconfig.tsbuildinfo` yang muncul sebagai *untracked file* di `git status`.
- **Akar Masalah:** Dua proses Next.js (`next dev` watcher dan `next build` compiler) menulis dan menghapus file manifest secara bersamaan di volume bernama `frontend_next` (`/app/.next`), sementara `.gitignore` baru mencantumkan `frontend/.next/` dan `next-env.d.ts` tetapi belum mencantumkan `*.tsbuildinfo`.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:**
  1. Menghentikan sementara watcher `nusabill-frontend` (`docker compose stop frontend`), membersihkan isi `/app/.next/*`, lalu menjalankan `npm run build` dalam container satu-kali jalan (`docker compose run --rm --no-deps frontend ... npm run build`) -> lulus bersih **`Compiled successfully in 18.4s`, `Generating static pages (21/21)`** (exit code `0`), diikuti pembersihan `.next` sebelum menyalakan kembali `next dev`.
  2. Menambahkan pola `*.tsbuildinfo` ke `.gitignore` dan memverifikasi `git status -s` bersih dari artefak cache TypeScript.
- **Aturan Baru:** Jangan pernah menjalankan `next build` secara paralel di dalam direktori `.next` yang sama dengan proses `next dev` yang sedang berjalan; hentikan watcher `frontend` terlebih dahulu atau gunakan direktori build terisolasi.
- **Cara Mencegah:** Saat memverifikasi build produksi frontend lokal maupun di skrip CI, jalankan `next build` pada container tanpa watcher `next dev` aktif, dan jaga seluruh file artefak build (`*.tsbuildinfo`, `.next/`) tetap tercantum di `.gitignore`.

---

## LSN-007: Interaksi Trigger Append-Only & Constraint PostgreSQL terhadap `/test/reset` dan Bug Injection
- **Tanggal:** 2026-12-15
- **Fase / Konteks:** Fase 10 (`/test/*` Hooks) & Fase 11 (Bug Injection `BUG_*`)
- **Temuan (Kejadian):**
  1. Pada Fase 10, pengosongan database menggunakan `DELETE FROM` ditolak oleh trigger PostgreSQL `BEFORE UPDATE OR DELETE ... FOR EACH ROW` (`ERRCODE 55000`) pada tabel `wallet_ledger`, `payment_events`, dan `audit_logs`.
  2. Pada Fase 11, jika `BUG_DOUBLE_CHARGE` hanya melewatkan lookup `existing_attempt`, retry pembayaran akan tertahan `409 INVALID_STATE_TRANSITION` (`PAID -> PAID`) atau ter-rollback oleh `uq_payment_attempts_user_idempotency_key`; sedangkan jika `BUG_NEGATIVE_BALANCE` langsung menulis nilai negatif ke `wallets.balance`, PostgreSQL melempar `500 CheckViolation` (`ck_wallets_balance_non_negative`).
- **Akar Masalah:** Pertahanan berlapis di level skema PostgreSQL (trigger append-only, `UNIQUE`, dan `CHECK` constraint dari Fase 1) bekerja sesuai desain untuk memblokir korupsi data, sehingga mekanisme reset test dan simulasi bug aplikasi harus dirancang selaras dengan perilaku engine PostgreSQL tanpa melemahkan skema DB.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:**
  1. `POST /test/reset` diimplementasikan memakai `TRUNCATE TABLE ... RESTART IDENTITY CASCADE` di bawah `pg_advisory_xact_lock` (`ADR-015`) yang mengosongkan ke-14 tabel bisnis tanpa menonaktifkan trigger; diverifikasi di `test_reset_truncates_append_only_tables_resets_runtime_and_seeds_baseline` bahwa `DELETE FROM audit_logs` pasca-reset tetap ditolak trigger DB.
  2. `BUG_DOUBLE_CHARGE` dan `BUG_NEGATIVE_BALANCE` diimplementasikan tanpa menyentuh/menghapus satu pun constraint PostgreSQL (`ADR-016`): retry `BUG_DOUBLE_CHARGE` memotong ulang wallet dengan suffix unik internal pada kolom DB, sementara `BUG_NEGATIVE_BALANCE` melepas `SELECT ... FOR UPDATE` + cek saldo dan mencatat debit penuh di `wallet_ledger` (membuat `SUM(wallet_ledger.amount) < 0` yang langsung tertangkap `GET /test/invariants`); seluruh regresi saat flag `OFF` lulus **`79 passed`** di `pytest`.
- **Aturan Baru:** Fitur testability (`/test/*`) dan bug injection (`BUG_*`) dilarang keras menghapus, mematikan, atau memperlemah trigger maupun constraint skema PostgreSQL.
- **Cara Mencegah:** Setiap kali merancang test hook atau simulasi bug baru (termasuk pada Tahap C `C2` & `C7` nanti), periksa terlebih dahulu seluruh `CheckConstraint`, `UniqueConstraint`, dan trigger di `backend/app/models/` serta `0001_initial_schema.py` sebelum menulis rencana implementasi.

---

## LSN-008: Duplikasi Literal SKU pada Seeder Order Demo Memicu `KeyError` terhadap Katalog Sumber
- **Tanggal:** 2026-12-16
- **Fase / Konteks:** Fase 13 — Implementasi `seed_demo_dataset()` (`backend/app/services/seed_service.py`)
- **Temuan (Kejadian):** Eksekusi pertama `test_demo_seed_is_idempotent_creates_1_2_10_30_5_50_and_preserves_invariants` gagal dengan `KeyError: 'DATA-BULANAN-15GB'` pada baris pengambilan produk untuk 50 order demo.
- **Akar Masalah:** `DEMO_ORDER_SKUS` menulis ulang daftar string literal SKU secara manual alih-alih merujuk konstanta sumber `SEED_PRODUCTS` yang berada di file yang sama (`seed_service.py`), sehingga terdapat satu nama SKU yang tidak identik dengan definisi asli katalog Fase 3.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:** Mengubah `DEMO_ORDER_SKUS` agar diturunkan langsung dari sumber tunggal `tuple(item["sku"] for item in SEED_PRODUCTS)`, lalu memverifikasi ulang seluruh suite `pytest` (`82 passed`) serta eksekusi ganda `python /scripts/seed.py`.
- **Aturan Baru:** Data turunan pada seeder atau fixture dilarang menulis ulang string kode/SKU literal bila konstanta sumber (`SEED_PRODUCTS`, `SEED_PROMOS`) sudah tersedia; selalu turunkan secara terprogram dari sumber tunggal.
- **Cara Mencegah:** Gunakan referensi langsung ke struktur data induk (`SEED_PRODUCTS` / `SEED_PROMOS`) dan jalankan test integrasi seeder terhadap database nyata sebelum menyerahkan pekerjaan.

---

## LSN-009: Drift Konstanta Akibat Mengandalkan Ringkasan Konteks Otomatis Tanpa Membaca Ulang `docs/SPEC.md`
- **Tanggal:** 2026-12-30
- **Fase / Konteks:** Transisi Fase 14 (Dokumentasi Serah-Terima) ke Tahap B (Desain Test Case)
- **Temuan (Kejadian):** Saat memeriksa silang `docs/SPEC.md` sebelum menurunkan `~333` Test Case Tahap B, ditemukan bahwa 8 dokumen sisa Fase 14 (`AUTHZ_MATRIX.md`, `STATE_TRANSITIONS.md`, `ERROR_CODES.md`, `DATA_DICTIONARY.md`, `TEST_DATA_CATALOG.md`, `UI_INVENTORY.md`, `KNOWN_LIMITATIONS.md`, `RISK_NOTES.md`) serta `TC_DESIGN_ADVISOR.md` memuat beberapa nama kode error, nama kolom, dan konstanta waktu (mis. expiry `30 menit`, `409 PROMO_EXPIRED`, `INV-YYYYMMDD-NNNNNN`) yang berbeda dari `docs/SPEC.md` (`15 menit` `BR-04`, `423 AUTH_LOCKED` `BR-08`, `422 PROMO_EXPIRED/PROMO_QUOTA_EXHAUSTED/PROMO_MIN_SPEND`, `422 REFUND_WINDOW_EXPIRED`, `422 PAYMENT_AMOUNT_OUT_OF_RANGE`, `NB-YYYYMM-XXXXXX`) serta berbeda dari 3 dokumen pertama Fase 14 (`SRS_RINGKAS.md`, `BUSINESS_RULES.md`, `API_CATALOG.md`).
- **Akar Masalah:** Pemotongan jendela konteks otomatis (*context window truncation*) terjadi di tengah Fase 14, dan ringkasan otomatis `<CONTEXT_SUMMARY>` mensintesis beberapa nama konstanta generik yang tidak identik dengan `docs/SPEC.md`. Agent langsung menulis sisa dokumen setelah pemotongan konteks dengan mempercayai `<CONTEXT_SUMMARY>` tanpa membuka kembali `docs/SPEC.md` dan file sumber.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:** Pekerjaan penulisan `TEST_CASES.md` langsung dihentikan sesuai Hierarki Sumber Kebenaran `AGENTS.md`, pertentangan dilaporkan secara transparan kepada pemilik proyek dengan evaluasi opsi, lalu seluruh 8 dokumen Fase 14, `TC_DESIGN_ADVISOR.md`, `TEST_STRATEGY.md`, `TEST_CASES.md`, `RTM.md`, dan output `docs-html/` diselaraskan langsung terhadap `docs/SPEC.md` + `ERD.md` + `API_CATALOG.md` + `UI_TESTIDS.md`.
- **Aturan Baru:** Ringkasan percakapan otomatis (`<CONTEXT_SUMMARY>`) **bukan** sumber kebenaran; setiap kali sesi dilanjutkan setelah pemotongan konteks, agent **wajib** membaca ulang `docs/SPEC.md` dan dokumen/kode sumber terkait sebelum menulis spesifikasi, test case, atau kode apa pun.
- **Cara Mencegah:** Tempatkan `<CONTEXT_SUMMARY>` di bawah kode pada hierarki verifikasi (hanya sebagai penunjuk progres tugas, tidak pernah sebagai sumber nama field, angka batas, status HTTP, atau kode error).

---

## LSN-010: Fuzzing OpenAPI Schemathesis Menangkap Crash `500` Karakter NUL (`0x00`) pada PostgreSQL `TEXT`/`JSONB`
- **Tanggal:** 2026-12-31
- **Fase / Konteks:** Tahap B (`Fase B4-1`) — Eksekusi perdana `TC-SYS-014` (`tests/contract/run_schemathesis.py`)
- **Temuan (Kejadian):** Saat menjalankan OpenAPI 3.1 property fuzzing menggunakan Schemathesis terhadap `41` operasi bisnis, fuzzer menemukan input `POST /auth/login` berisi karakter NUL Unicode (`\u0000`) di field `email` yang menjatuhkan server menjadi **`500 INTERNAL_ERROR`** (`sqlalchemy.exc.DataError: (psycopg.DataError) PostgreSQL text fields cannot contain NUL (0x00) bytes`). Selain itu, Schemathesis v3 memerlukan `schemathesis.experimental.OPEN_API_3_1.enable()` untuk skema FastAPI OpenAPI 3.1.0 serta filter header wire-safe RFC 7230 agar tidak mengirim control byte mentah yang ditolak di level socket TCP Uvicorn sebelum mencapai ASGI middleware.
- **Akar Masalah:** Spesifikasi JSON (RFC 8259) dan URL percent-encoding (`%00`) mengizinkan karakter `U+0000` di dalam string yang sah secara sintaksis Pydantic `str`, sementara engine C PostgreSQL menolak keras byte `0x00` pada seluruh parameter/kolom `VARCHAR`, `TEXT`, dan `JSONB`. Tanpa sanitasi di batas masuk HTTP, setiap endpoint yang meneruskan input string klien ke query SQL/JSONB berisiko melempar `500` alih-alih `422 VALIDATION_ERROR`.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:**
  1. Menambahkan test regresi `test_lsn_010_regression_nul_byte_in_json_and_query_returns_422_not_500` (`backend/tests/test_stage_b_defense_proofs.py`) dan `TC-SYS-014 (LSN-010 Regression)` (`tests/api/specs/01-system-contract.spec.ts`), serta memverifikasi test gagal (`500 != 422`) sebelum perbaikan (`AGENTS.md` #9).
  2. Mengimplementasikan `NulByteGuardMiddleware` di `backend/app/core/middleware.py` (dipasang di dalam `RequestIdMiddleware` pada `backend/app/main.py`) yang menolak byte `0x00` pada `path`, URL-decoded `query_string`, `headers`, maupun string JSON ter-decode dengan **`422 VALIDATION_ERROR`** beramplop `{code, message, details}` + `X-Request-Id`, sambil memutar ulang exact raw body bytes untuk verifikasi HMAC webhook.
  3. Verifikasi pasca-perbaikan lulus penuh: `pytest` **`193 passed`**, Playwright API **`11 passed`**, dan Schemathesis **`Fuzzed 41 business operations (300 generated cases), 0 HTTP 5xx, 100% error envelopes valid`**.
- **Aturan Baru:** Seluruh API FastAPI yang bermuara ke PostgreSQL wajib menolak karakter NUL (`0x00` / `\u0000` / `%00`) di batas masuk ASGI sebagai `422 VALIDATION_ERROR`, dan fuzzer kontrak tidak boleh mem-filter `\u0000` pada body JSON agar ketahanan sanitasi terus teruji.
- **Cara Mencegah:** Pertahankan `NulByteGuardMiddleware` di lapisan ASGI terluar setelah `RequestIdMiddleware` serta jalankan `tests/contract/run_schemathesis.py` sebagai bagian dari gerbang kontrak OpenAPI.

---

## LSN-011: Efek Saldo Seeding Order `REFUNDED` pada `/test/seed` Wajib Di-snapshot Sesudah Seeding
- **Tanggal:** 2026-12-31
- **Fase / Konteks:** Tahap B (`Fase B4-4`) — Eksekusi perdana `TC-ORD-031..033` (`tests/api/specs/05-orders-and-state-machine.spec.ts`)
- **Temuan (Kejadian):** Asersi akhir `expect(wallet.balance).toBe(200_000)` pada `TC-ORD-031..033` gagal karena saldo aktual bernilai `250_000` (`200_000 + 50_000`).
- **Akar Masalah:** Test membuat user dengan `initial_balance: 200_000`, lalu memanggil `POST /test/seed` untuk membuat 10 order di seluruh `OrderStatus` (termasuk `REFUNDED` senilai `Rp50.000`). Agar invarian `wallets.balance == SUM(wallet_ledger.amount)` (`BR-09`) tetap valid, `/test/seed` mendanai pembelian historis (`TOPUP +50.000` lalu `PURCHASE -50.000`) dan menambahkan entri pengembalian dana (`REFUND +50.000`), sehingga saldo pasca-seed menjadi `250.000` sebelum uji negatif dijalankan.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:** Mengambil snapshot `walletBefore` melalui `GET /me/wallet` tepat **setelah** `seedOrdersAcrossStatuses(...)` selesai dan sebelum 26 panggilan negatif `/pay`, `/submit`, `/cancel` dieksekusi, lalu memverifikasi `expect(walletAfter.balance).toBe(walletBefore.balance)` + `assertInvariantsOk`, serta menjalankan ulang seluruh suite `npm run test:api`.
- **Aturan Baru:** Setiap test yang memeriksa ketiadaan mutasi saldo (*no-side-effect balance assertion*) setelah menggunakan `POST /test/seed` dengan status `REFUNDED` wajib mengambil baseline `walletBefore` sesudah panggilan `/test/seed` selesai (atau membaca `wallet_balance` dari respons `/test/seed`), bukan mengasumsikan `initial_balance` pra-seed.
- **Cara Mencegah:** Selalu lakukan pembacaan state `before` tepat sesudah seluruh langkah *Arrange/Seed* tuntas dan tepat sebelum langkah *Act* dimulai.

---

## LSN-012: Balapan Paralel `POST /orders` Ber-`Idempotency-Key` Sama Memicu `500 IntegrityError` Akibat Ketiadaan Row Lock Pra-Insert
- **Tanggal:** 2026-12-31
- **Fase / Konteks:** Tahap B (`Fase B4-4`) — Eksekusi perdana `TC-ORD-014` (`tests/api/specs/05-orders-and-state-machine.spec.ts`)
- **Temuan (Kejadian):** Saat `TC-ORD-014` menembakkan `4` request `POST /orders` secara paralel (`Promise.all`) untuk pelanggan yang sama dengan header `Idempotency-Key` dan payload identik, salah satu request kalah balapan dan mengembalikan **`500 INTERNAL_ERROR`** (`psycopg.errors.UniqueViolation: duplicate key value violates unique constraint "uq_orders_user_idempotency_key"`).
- **Akar Masalah:** Berbeda dari `topup_wallet_instant` (yang mengunci row `Wallet` lebih dulu) dan `execute_order_wallet_payment` (yang mengunci row `Order` lebih dulu), `create_order()` pada `backend/app/services/order_service.py` mengecek `SELECT ... FROM orders WHERE user_id = owner_id AND idempotency_key = key` tanpa mengambil row lock apa pun dan tanpa menangani `IntegrityError` pada `INSERT`. Akibatnya terjadi jendela TOCTOU (*time-of-check to time-of-use*): seluruh worker konkuren membaca `existing is None` secara bersamaan, lalu worker ke-2..N menabrak constraint unik PostgreSQL.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:**
  1. Menambahkan test regresi multithreaded `test_lsn_012_regression_parallel_create_order_same_idempotency_key_serializes_without_integrity_error` di `backend/tests/test_stage_b_defense_proofs.py` dan membuktikan kegagalannya (`UniqueViolation uq_orders_user_idempotency_key`) sebelum perubahan kode (`AGENTS.md` #9).
  2. Memperbaiki `create_order()` di `backend/app/services/order_service.py` agar mengambil row lock `SELECT users.id ... FOR UPDATE` pada `owner_id` saat `cleaned_key is not None` sebelum memeriksa `existing` (ditambah fallback `except IntegrityError` pada `db.flush()` yang me-replay pemenang atau mengembalikan `409 IDEMPOTENCY_CONFLICT` sesuai `BR-02`), serta memperketat `TC-ORD-014` agar menuntut keempat respons paralel mengembalikan `201 Created` dengan `order.id` identik.
  3. Memverifikasi seluruh suite `pytest` backend (`194 passed`) dan seluruh suite Playwright API `npm run test:api` (`111 passed`, `0 failed`).
- **Aturan Baru:** Setiap endpoint *create* yang mendukung `Idempotency-Key` pada entitas yang belum ada (`INSERT`) wajib menserialisasi pemeriksaan `existing` di bawah row lock entitas induk (`User`/`Wallet` pemilik) DAN menyertakan fallback tangkapan `IntegrityError` pada constraint unik idempotensi agar balapan paralel selalu idempoten (`2xx` atau `409 IDEMPOTENCY_CONFLICT`) dan tidak pernah bocor sebagai `500`.
- **Cara Mencegah:** Sertakan skenario *N-way parallel same-key race* (`Promise.all` / `Barrier`) pada setiap endpoint yang menerima header `Idempotency-Key`.

---

## LSN-013: `ValidationError.errors()` Mentah pada Pydantic v2 Menyebabkan Crash `500` Saat `@field_validator` Melempar `ValueError`
- **Tanggal:** 2026-12-31
- **Fase / Konteks:** Tahap B (`Fase B4-5`) — Eksekusi perdana `TC-PAY-025` (`tests/api/specs/07-gateway-modes-and-callbacks.serial.spec.ts`)
- **Temuan (Kejadian):** Mengirim payload webhook `POST /payments/callback` ber-signature HMAC valid tetapi memiliki `provider_event_id: "   "` (hanya spasi) mengembalikan **`500 INTERNAL_ERROR`** alih-alih **`422 VALIDATION_ERROR`**.
- **Akar Masalah:** Karena `handle_payment_callback` (`backend/app/api/payments.py`) harus membaca `raw_body = await request.body()` lebih dulu demi verifikasi HMAC raw bytes, endpoint tersebut memanggil `PaymentCallbackRequest.model_validate(parsed_json)` secara manual dan menangkap `pydantic.ValidationError` lalu meneruskan `details={"errors": exc.errors()}` ke `AppError`. Pada Pydantic v2, kegagalan di dalam `@field_validator` menyisipkan objek Python hidup `ctx={"error": ValueError("Field cannot be blank.")}` di dalam `exc.errors()`, sehingga `JSONResponse` melempar `TypeError: Object of type ValueError is not JSON serializable` (berbeda dari `RequestValidationError` global di `errors.py` yang sudah menyaring hanya `loc`, `msg`, `type`).
- **Perbaikan yang Diterapkan & Bukti Verifikasi:**
  1. Menambahkan test regresi `test_lsn_013_regression_webhook_callback_custom_validator_error_returns_422_not_500` di `backend/tests/test_stage_b_defense_proofs.py` dan membuktikan kegagalannya (`500 != 422`) sebelum perbaikan (`AGENTS.md` #9).
  2. Mengekstrak helper tunggal `sanitize_validation_errors()` di `backend/app/core/errors.py` dan menggunakannya baik di `handle_validation_error` maupun di `handle_payment_callback` (`backend/app/api/payments.py`).
  3. Memverifikasi ulang seluruh suite `pytest` backend (`196 passed`) dan seluruh suite Playwright API `npm run test:api` (`146 passed`, `0 failed`).
- **Aturan Baru:** Jangan pernah memasukkan keluaran mentah `pydantic.ValidationError.errors()` langsung ke `JSONResponse` atau `AppError.details`; selalu lewati melalui `sanitize_validation_errors()` (atau `exc.errors(include_context=False)`) agar objek exception Python di dalam `ctx` tidak memicu `500 TypeError`.
- **Cara Mencegah:** Setiap endpoint yang memanggil `BaseModel.model_validate()` secara manual wajib diuji dengan input yang memicu custom `@field_validator` / `@model_validator` (`ValueError`), bukan hanya pelanggaran tipe bawaan.

---

## LSN-014: Balapan Rotasi Single-Use Refresh Token Konkuren pada BFF Next.js Memicu Kill-Switch Replay `IMP-03` (`401` Logout Paksa)
- **Tanggal:** 2026-12-31
- **Fase / Konteks:** Tahap B (`Fase B5-2`) — Eksekusi perdana `TC-E2E-006` (`tests/e2e/specs/02-customer-and-staff-regression.e2e.spec.ts`)
- **Temuan (Kejadian):** Setelah jam virtual `/test/clock` dimajukan `+901` detik (sehingga cookie `nusabill_access_token` 15 menit kedaluwarsa sementara `nusabill_refresh_token` 7 hari masih aktif), navigasi `page.goto('/orders/' + orderId)` justru mencabut sesi pengguna dan melempar browser ke `/login?next=%2Forders%2F...` alih-alih merotasi sesi secara transparan.
- **Akar Masalah:** Dalam mode React 19 `reactStrictMode: true` serta saat komponen halaman memuat beberapa endpoint paralel (`GET /api/session/me` + `GET /api/backend/...` atau double-effect `/api/backend/products`), browser mengirimkan 2+ request HTTP paralel ke Next.js BFF dengan membawa cookie `nusabill_access_token` yang sama (sudah kedaluwarsa) dan `nusabill_refresh_token` yang sama (`R1`) sebelum header `Set-Cookie` rotasi pertama sempat kembali ke browser. Kedua handler BFF memanggil `POST /auth/refresh` ke FastAPI menggunakan `R1`: request #1 sukses merotasi `R1 -> R2` (`200 OK`), namun beberapa milidetik kemudian request #2 tiba membawa `R1` yang kini memiliki `replaced_by_id != null`, sehingga memicu **kill-switch anti-replay `IMP-03`** (`_revoke_all_active_refresh_tokens`) yang mematikan `R2` dan mengeluarkan user!
- **Perbaikan yang Diterapkan & Bukti Verifikasi:**
  1. Kegagalan dibuktikan lebih dulu melalui `TC-E2E-006` dan trace log backend (`POST /auth/refresh -> 200 OK` disusul `POST /auth/refresh -> 401 Unauthorized` pada token yang sama).
  2. Menerapkan *in-process single-flight coalescing* (`inFlight: Map<string, Promise<...>>`) ditambah *grace window cache* `3.000 ms` (`recentSuccess`) per nilai `refreshToken` pada `tryRotateRefreshToken()` di `frontend/src/lib/server-backend.ts`, sehingga request BFF paralel dari browser yang sama berbagi satu hasil rotasi `/auth/refresh` tanpa mengirim ulang token sekali-pakai yang sudah dirotasi.
  3. Memverifikasi `TC-E2E-006` lulus (`8.9s`) dan seluruh suite Browser E2E penuh lulus (`25 passed`, `0 failed`).
- **Aturan Baru:** Setiap arsitektur BFF yang menyimpan *single-use rotating refresh token* di dalam cookie `httpOnly` wajib mendeduplikasi (*single-flight* + *short grace memoization* 2–3 detik) panggilan `POST /auth/refresh` berdasarkan nilai `refresh_token` masuk agar request paralel browser atau double-mount `StrictMode` tidak memicu *false-positive replay revocation*.
- **Cara Mencegah:** Selalu uji skenario kedaluwarsa access token (`+901s`) melalui navigasi halaman penuh di browser nyata (bukan hanya panggilan sekuensial satu-per-satu di API test).

---

## LSN-015: Audit Otomatis `@axe-core/playwright` (`TC-E2E-022`) Menangkap Pelanggaran WCAG 2.1 AA `critical` (`select-name` & `label`) pada Kontrol Form Next.js
- **Tanggal:** 2026-12-31
- **Fase / Konteks:** Tahap B (`Fase B5-2`) — Eksekusi perdana `TC-E2E-022` (`tests/e2e/specs/03-filters-mobile-a11y-visual.e2e.spec.ts`)
- **Temuan (Kejadian):** Pemindaian aksesibilitas WCAG 2.1 A/AA otomatis menggunakan `@axe-core/playwright` gagal dengan temuan pelanggaran tingkat `critical` (`select-name` dan `label`) pada `/catalog`, `/wallet`, `/cs/refunds`, dan `/admin/products` (sementara `/login` dan `/orders/[id]` bersih `0` pelanggaran).
- **Akar Masalah:** Banyak elemen `<label>` ditulis sebagai elemen saudara (`sibling`) di atas `<input>` atau `<select>` tanpa pasangan atribut `htmlFor` + `id` (berbeda dari `/login` dan `/register` yang sudah memakai `htmlFor`), serta beberapa dropdown filter ringkas (seperti `wallet-ledger-type-select`) hanya mengandalkan opsi pertama tanpa `aria-label`. Secara visual label terlihat oleh pengguna awas, tetapi pohon aksesibilitas DOM (*accessibility tree* untuk screen reader) tidak memiliki *accessible name*.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:**
  1. Kegagalan dibuktikan lebih dulu melalui output JSON pelanggaran `TC-E2E-022` (`AGENTS.md` #9).
  2. Menambahkan asosiasi eksplisit `htmlFor`/`id` serta `aria-label` pada kontrol form/tabel di seluruh halaman portal (`catalog`, `wallet`, `orders`, `orders/[id]`, `refunds`, `cs/customers`, `cs/orders`, `cs/refunds`, `admin/products`, `admin/promos`, `admin/users`, `admin/audit-logs`) tanpa mengubah satu pun `data-testid` maupun piksel tata letak visual.
  3. Memverifikasi `TC-E2E-022` lulus (`0` pelanggaran `critical`/`serious` di ke-6 halaman) serta snapshot visual `TC-E2E-023` & `TC-E2E-024` tetap cocok tanpa pembaruan baseline (`25 passed`).
- **Aturan Baru:** Setiap elemen form HTML (`<input>`, `<select>`, `<textarea>`) di Next.js wajib memiliki *accessible name* terprogram melalui `<label htmlFor="...">` + `id="..."` (atau `aria-label` eksplisit untuk kontrol filter/baris tabel tanpa label teks terlihat), tidak boleh hanya mengandalkan kedekatan visual `<label>` saudara atau `placeholder`.
- **Cara Mencegah:** Pertahankan `TC-E2E-022` (`@axe-core/playwright` tag `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`) di dalam suite regresi E2E CI.

---

## LSN-016: Bind-Mount Docker Desktop Windows ke Container Linux `next dev` Membutuhkan Restart Container Saat Inotify Tidak Terpicu
- **Tanggal:** 2026-12-31
- **Fase / Konteks:** Tahap B (`Fase B5-2`) — Verifikasi pasca-edit file `frontend/src/*` pada container `nusabill-frontend`
- **Temuan (Kejadian):** Sesaat setelah mengedit `frontend/src/lib/server-backend.ts` dan halaman `frontend/src/app/**/page.tsx` di host Windows, isi file di dalam container (`docker exec nusabill-frontend grep ...`) sudah berubah, tetapi proses `next dev` di dalam container belum mengompilasi ulang bundle karena event *inotify* lintas filesystem Windows -> WSL2 -> Docker volume `.next` tidak selalu terpicu instan.
- **Akar Masalah:** `next dev` di Linux mengandalkan *native filesystem watcher* (`inotify`) tanpa polling secara default, sedangkan perubahan file yang ditulis langsung pada host Windows melalui bind-mount `./frontend:/app` + named volume `frontend_next:/app/.next` kadang tidak memancarkan sinyal `inotify` ke proses Node di dalam container.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:** Menjalankan `docker restart nusabill-frontend` (siap dalam `2.1s`) sehingga Next.js memuat ulang modul sumber terbaru, yang langsung dikonfirmasi oleh kelulusan `TC-E2E-006`, `TC-E2E-022`, dan suite penuh `25 passed`.
- **Aturan Baru:** Setiap kali mengubah kode `frontend/src/*` dari host Windows sementara `nusabill-frontend` berjalan di Docker Desktop, jalankan `docker restart nusabill-frontend` dan tunggu status `Ready` sebelum mengeksekusi verifikasi Playwright E2E agar tidak menguji bundle `.next` yang basi.
- **Cara Mencegah:** Selalu restart `nusabill-frontend` (atau tunggu kompilasi eksplisit di `docker logs nusabill-frontend`) sebelum menjalankan E2E pasca-perubahan kode frontend.

---

## LSN-017: Threshold `p(95) < 200ms` pada `k6/smoke.js` (`category=DATA`) Tidak Membunuh `BUG_SLOW_CATALOG` karena Ukuran Halaman Hanya 10 Baris
- **Tanggal:** 2026-12-31
- **Fase / Konteks:** Tahap B (`Fase B6`) — Eksekusi perdana `TC-PERF-001` / `TC-META-011`
- **Temuan (Kejadian):** Dengan `BUG_SLOW_CATALOG=true`, `smoke.js` (`GET /products?category=DATA`) mencatat `p95=147ms` (`< 200ms` → LULUS), sehingga mutan #7 **tidak terbunuh** oleh smoke. Sebaliknya `stress-soak-benchmark.js` (campuran `page_size=20`) mencatat `p95=286ms` (mutan tanpa bug: `24ms`) sehingga threshold `200ms` gagal (`KILLED`).
- **Akar Masalah:** Penundaan mutan adalah `pg_sleep(0.012)` per baris halaman (N+1). `category=DATA` hanya mengembalikan `10` baris (≈ `10 x 12ms + query` ≈ `140ms`), sedangkan `docs/BUG_INJECTION.md` & `docs/TEST_CASES.md` mengasumsikan ±`20` baris (`240–300ms`). Dokumen tidak memverifikasi angka itu terhadap ukuran halaman skenario `TC-PERF-001`.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:** Atas keputusan pemilik proyek (Opsi A), `k6/smoke.js` menambahkan satu request `GET /products` tanpa filter (halaman penuh `20` baris) bertag `catalog_list`, dengan threshold `p(95)<200ms` tidak diubah. Bukti: normal `p95=21.9ms` (exit `0`); `BUG_SLOW_CATALOG=true` `p95=295.2ms` (exit `99`, `KILLED`); mutan dimatikan kembali hijau (exit `0`).
- **Aturan Baru:** Threshold latensi untuk menangkap mutan performa wajib divalidasi terhadap ukuran halaman nyata skenario (jumlah baris x penundaan per baris), bukan hanya angka teoretis dokumen.
- **Cara Mencegah:** Setiap Mutation Gate performa harus dibuktikan `KILLED` dengan angka `before/after` hasil eksekusi nyata sebelum RTM ditandai `VERIFIED`.

---

## LSN-018: Threshold Terfilter `{scenario:recovery}` Lulus Hampa (`n=0`) dan Jendela Pemulihan Spike Diukur Terlalu Dini
- **Tanggal:** 2026-12-31
- **Fase / Konteks:** Tahap B (`Fase B6`) — Eksekusi perdana `k6/spike.js` (`TC-PERF-003`)
- **Temuan (Kejadian):** Run pertama melaporkan `http_req_duration{scenario:recovery} n=0` namun threshold `p(95)<500` berstatus `PASS` (lulus hampa). Run kedua (jendela pemulihan dimulai 6 detik pasca-lonjakan) menunjukkan `p90=30.026ms` — backend dev (1 proses `uvicorn`, `120` VU) masih menahan request ±30 detik pasca-lonjakan.
- **Akar Masalah:** (1) `k6` menganggap threshold pada metrik submetrik kosong sebagai lulus. (2) `TC-PERF-003` mengizinkan waktu pulih `< 30 detik`, tetapi skrip mengukur latensi pemulihan hanya 6 detik setelah lonjakan.
- **Perbaikan yang Diterapkan & Bukti Verifikasi:** Menambahkan guard `http_reqs{scenario:recovery}: count>100` dan memulai jendela pemulihan `30` detik setelah lonjakan. Run ulang: `n=957`, `p95=232ms` (`<500ms`), seluruh threshold `PASS`.
- **Aturan Baru:** Setiap threshold `k6` pada submetrik terfilter wajib dipasangkan dengan guard jumlah sampel (`count>N`) agar tidak lulus hampa.
- **Cara Mencegah:** Periksa `n=` pada ringkasan setiap metrik terfilter sebelum menyatakan threshold lulus. **Catatan temuan:** backend mode dev tersaturasi ±30 detik pada `120` VU (`p99=2.6s` saat pemulihan); dicatat sebagai batasan di `docs/PERFORMANCE.md`, bukan diubah (di luar scope Tahap B).
