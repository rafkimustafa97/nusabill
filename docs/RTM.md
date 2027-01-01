# Requirement Traceability Matrix (`docs/RTM.md`) — NusaBill (Tahap B)

> **Status Dokumen:** Terkunci (`100%` Cakupan Desain atas `BR-01..23` Aktif, `IMP-01..12`, `FR-001..032`, dan `8/8 BUG_*` pada Profil `24/24 Opsi D — 333 TC`).
> **Rujukan Katalog Skenario:** [`docs/TEST_CASES.md`](./TEST_CASES.md) & [`docs/TEST_STRATEGY.md`](./TEST_STRATEGY.md).

---

## 1. Pemetaan Aturan Bisnis (`BR-01` s/d `BR-23` di `docs/SPEC.md`) ke Test Case & Otomasi

| ID Aturan | Ringkasan Aturan Bisnis (`docs/SPEC.md` §4) | Prio | TC-ID Terpetakan (`docs/TEST_CASES.md`) | Layer Uji | Target File Otomasi (Gelombang 2 `B4`–`B7`) | Status Desain / Otomasi |
|---|---|---|---|---|---|---|
| **`BR-01`** | Saldo tidak pernah negatif, termasuk saat transaksi paralel berjalan bersamaan (`SELECT ... FOR UPDATE` + `ck_wallets_balance_non_negative`). | `P0` | `TC-WLT-024..033`, `TC-PAY-011`, `TC-PAY-024`, `TC-E2E-004`, `TC-PERF-004`, `TC-META-006` | `API`, `Unit/DB`, `E2E`, `k6`, `CI Gate` | `tests/api/specs/04-wallet-topup-concurrency.spec.ts`, `backend/tests/test_stage_b_defense_proofs.py`, `tests/e2e/specs/02-customer-and-staff-regression.e2e.spec.ts` | `AUTOMATED_API_E2E (PASS)` (`k6 B6`) |
| **`BR-02`** | Pembayaran idempoten berdasarkan `(user_id, Idempotency-Key)` + fingerprint payload; key sama dgn payload beda -> `409 IDEMPOTENCY_CONFLICT`. | `P0` | `TC-WLT-016..022`, `TC-ORD-012..014`, `TC-PAY-003..007`, `TC-PAY-010`, `TC-META-005` | `API`, `CI Gate` | `tests/api/specs/04-wallet-topup-concurrency.spec.ts`, `tests/api/specs/05-orders-and-state-machine.spec.ts`, `tests/api/specs/07-payments-idempotency-and-webhook.spec.ts` | `AUTOMATED_B4_5 (PASS)` |
| **`BR-03`** | Promo kedaluwarsa (`422 PROMO_EXPIRED`), kuota habis (`422 PROMO_QUOTA_EXHAUSTED`), atau kurang minimum belanja (`422 PROMO_MIN_SPEND`) ditolak spesifik & berurutan. | `P0` | `TC-PRM-015..028`, `TC-PRM-031`, `TC-PRM-035..038`, `TC-E2E-003`, `TC-META-007` | `API`, `Unit/DB`, `E2E`, `CI Gate` | `tests/api/specs/06-promos-calculation-and-quota.spec.ts`, `tests/api/specs/06-promos-clock-and-gateway.serial.spec.ts`, `tests/e2e/specs/02-customer-and-staff-regression.e2e.spec.ts` | `AUTOMATED_B5_2 (PASS — API + E2E)` |
| **`BR-04`** | Order `PENDING_PAYMENT` kedaluwarsa otomatis setelah **`15 menit` (`900` detik)**. | `P0` | `TC-ORD-021`, `TC-ORD-042..052`, `TC-E2E-006` | `API`, `E2E` | `tests/api/specs/05-order-expiry-window.serial.spec.ts`, `tests/e2e/specs/02-customer-and-staff-regression.e2e.spec.ts` | `AUTOMATED_B5_2 (PASS — API + E2E)` |
| **`BR-05`** | Refund hanya dari `PAID`/`COMPLETED`, `<= 7 hari` inklusif (`604.800s` -> `422 REFUND_WINDOW_EXPIRED`), maks 1 refund/order (`REFUND_REJECTED` final), sebesar `orders.total` (`> 0`). | `P0` | `TC-ORD-024..025`, `TC-ORD-034..035`, `TC-RFD-001..014`, `TC-E2E-009` | `API`, `E2E` | `tests/api/specs/08-invoices-and-refunds.spec.ts`, `tests/api/specs/08-invoice-refund-clock.serial.spec.ts`, `tests/e2e/specs/01-core-smoke-and-rbac.e2e.spec.ts` | `AUTOMATED_B5_2 (PASS — API + E2E)` |
| **`BR-06`** | `CS` hanya boleh meng-`approve` refund `<= Rp500.000` (`> Rp500.000` -> `403 REFUND_LIMIT_EXCEEDED`); di atas itu hanya `ADMIN` (`CS` bebas `reject`). | `P0` | `TC-RFD-016..019`, `TC-E2E-009..010`, `TC-META-009` | `API`, `E2E`, `CI Gate` | `tests/api/specs/08-invoices-and-refunds.spec.ts`, `tests/e2e/specs/01-core-smoke-and-rbac.e2e.spec.ts`, `tests/e2e/specs/02-customer-and-staff-regression.e2e.spec.ts` | `AUTOMATED_B5_2 (PASS — API + E2E)` |
| **`BR-07`** | `CUSTOMER` tidak dapat mengakses resource milik customer lain (by-ID -> `404 NOT_FOUND`; filter koleksi -> `403 FORBIDDEN`). | `P0` | `TC-ORD-016`, `TC-INV-003`, `TC-RFD-010`, `TC-RFD-012`, `TC-RBAC-002..005`, `TC-E2E-007`, `TC-META-008` | `API`, `E2E`, `CI Gate` | `tests/api/specs/09-authz-matrix-and-admin.spec.ts`, `tests/api/specs/08-invoices-and-refunds.spec.ts`, `tests/e2e/specs/01-core-smoke-and-rbac.e2e.spec.ts` | `AUTOMATED_B5_2 (PASS — API + E2E)` |
| **`BR-08`** | `5` kali login gagal berturut-turut mengunci akun selama `15 menit` (`423 AUTH_LOCKED`); login berhasil / habis masa kunci mereset hitungan. | `P0` | `TC-AUT-013..018`, `TC-ADM-005`, `TC-E2E-016` | `API`, `E2E` | `tests/api/specs/02-auth-register-login.spec.ts`, `tests/api/specs/02-auth-clock-ttl.serial.spec.ts`, `tests/e2e/specs/02-customer-and-staff-regression.e2e.spec.ts` | `AUTOMATED_B5_2 (PASS — API + E2E)` |
| **`BR-09`** | Setiap perubahan saldo menulis baris `wallet_ledger` append-only dalam transaksi yang sama; `wallets.balance == SUM(wallet_ledger.amount)`. | `P0` | `TC-SYS-008..009`, `TC-WLT-003..007`, `TC-WLT-025..033`, `TC-ORD-052`, `TC-META-001`, `TC-PERF-002`, `TC-PERF-004` | `API`, `Unit/DB`, `k6` | `tests/api/specs/04-wallet-topup-concurrency.spec.ts`, `backend/tests/test_stage_b_defense_proofs.py`, `tests/k6/*.js` | `AUTOMATED_B4_3 (PASS)` (`k6 B6`) |
| **`BR-10`** | Login Admin, CRUD produk/promo, perubahan user, late callback, dan keputusan refund dicatat ke `audit_logs` append-only. | `P1` | `TC-SYS-010`, `TC-AUT-010`, `TC-CAT-017`, `TC-CAT-022`, `TC-CAT-024`, `TC-PRM-014`, `TC-PAY-021`, `TC-RFD-016`, `TC-RFD-019`, `TC-ADM-004`, `TC-ADM-010..012`, `TC-E2E-013` | `API`, `Unit/DB`, `E2E` | `tests/api/specs/09-authz-matrix-and-admin.spec.ts`, `backend/tests/test_stage_b_defense_proofs.py`, `tests/e2e/specs/02-customer-and-staff-regression.e2e.spec.ts` | `AUTOMATED_B5_2 (PASS — API + E2E)` |
| **`BR-11`** | Satu event webhook provider hanya diproses satu kali berdasarkan `(provider, provider_event_id)` (`duplicate: true`). | `P0` | `TC-PAY-013`, `TC-PAY-017` | `API` | `tests/api/specs/07-gateway-modes-and-callbacks.serial.spec.ts` | `AUTOMATED_B4_5 (PASS)` |
| **`BR-12`** | Status `payment_attempts` bersifat maju-saja: attempt terminal (`PAID`/`FAILED`/`CANCELLED`/`EXPIRED`) tidak pernah mundur ke `PENDING`. | `P0` | `TC-PAY-018`, `TC-PAY-019` | `API` | `tests/api/specs/07-gateway-modes-and-callbacks.serial.spec.ts` | `AUTOMATED_B4_5 (PASS)` |
| **`BR-13`** | Webhook dengan signature HMAC tidak valid ditolak `401 WEBHOOK_SIGNATURE_INVALID`, tetap dicatat forensik di `payment_events`, dan tidak mengubah status apa pun. | `P0` | `TC-SYS-011..012`, `TC-PAY-015..016`, `TC-RBAC-020` | `API`, `Unit/DB` | `tests/api/specs/07-gateway-modes-and-callbacks.serial.spec.ts`, `backend/tests/test_stage_b_defense_proofs.py` | `AUTOMATED_B4_5 (PASS)` |
| `BR-14` | Kurang/lebih bayar VA (`ADJUSTMENT`). | — | *Out-of-Scope Tahap A (`docs/KNOWN_LIMITATIONS.md` §1 — Dijadwalkan Tahap C `7C`)* | — | — | `DEFERRED_STAGE_C` |
| **`BR-15`** | Callback `PAID` setelah order `EXPIRED`/`CANCELLED`: order tetap `EXPIRED` & tercatat di `audit_logs` *(kredit `ADJUSTMENT` dana eksternal di Tahap C `7F`)*. | `P0` | `TC-PAY-021`, `TC-PAY-022`, `TC-PAY-023` | `API` | `tests/api/specs/07-gateway-modes-and-callbacks.serial.spec.ts` | `AUTOMATED_B4_5 (PASS)` |
| **`BR-16`** | Satu attempt `PENDING` aktif per order; memulai attempt baru membatalkan attempt `PENDING` lama ke `CANCELLED`. | `P1` | `TC-ORD-048`, `TC-PAY-008` | `API` | `tests/api/specs/07-gateway-modes-and-callbacks.serial.spec.ts`, `tests/api/specs/05-order-expiry-window.serial.spec.ts` | `AUTOMATED_B4_5 (PASS)` |
| `BR-17` | Batas min/maks & masa berlaku channel dari `payment_method_config`. | — | *Out-of-Scope Tahap A (`docs/KNOWN_LIMITATIONS.md` §1 — Dijadwalkan Tahap C `7B..7F`)* | — | — | `DEFERRED_STAGE_C` |
| **`BR-18`** | Top-up mengkredit saldo saat `PAID`, dibatasi `Rp10.000..Rp10.000.000`/tx dan `Rp20.000.000`/hari kalender UTC (`422 PAYMENT_AMOUNT_OUT_OF_RANGE`). | `P0` | `TC-WLT-002..012`, `TC-WLT-023`, `TC-E2E-001` | `API`, `E2E` | `tests/api/specs/04-wallet-topup-concurrency.spec.ts`, `tests/api/specs/04-wallet-utc-rollover.serial.spec.ts`, `tests/e2e/specs/01-core-smoke-and-rbac.e2e.spec.ts` | `AUTOMATED_B5_2 (PASS — API + E2E)` |
| **`BR-19`** | Tagihan pokok `orders.total = subtotal - discount` murni tanpa fee; `payment_attempts.fee = 0` pada metode `WALLET` Tahap A *(fee `> 0` di Tahap C `7F`)*. | `P1` | `TC-ORD-001`, `TC-PRM-001..005`, `TC-RFD-001` | `API` | `tests/api/specs/05-orders-and-state-machine.spec.ts`, `tests/api/specs/06-promos-calculation-and-quota.spec.ts` | `AUTOMATED_B4_4 (PASS)` |
| `BR-20` | Pelunasan split payment multi-attempt & auto-refund attempt parsial saat expire. | — | *Pelunasan tunggal `WALLET` tercakup di `TC-PAY-003/013`; split multi-attempt di Tahap C `7G`* | — | — | `DEFERRED_STAGE_C` |
| **`BR-21`** | Nominal refund sebesar `orders.total` dikembalikan ke saldo `WALLET` *(refund asinkron `ORIGINAL_METHOD` di Tahap C `7G`)*. | `P0` | `TC-RFD-001`, `TC-RFD-016`, `TC-RFD-018`, `TC-E2E-009` | `API`, `E2E` | `tests/api/specs/08-invoices-and-refunds.spec.ts`, `tests/e2e/specs/01-core-smoke-and-rbac.e2e.spec.ts` | `AUTOMATED_B5_2 (PASS — API + E2E)` |
| **`BR-22`** | Fondasi rekonsiliasi: `payment_attempts.status` asli tetap `PAID` saat order direfund & `GET /test/invariants` hijau *(endpoint laporan harian di Tahap C `7G`)*. | `P1` | `TC-RFD-024`, `TC-WLT-032` | `API` | `tests/api/specs/08-invoices-and-refunds.spec.ts` | `AUTOMATED_B4_5 (PASS)` |
| **`BR-23`** | Pelaku `approve` atau `reject` refund dilarang sama dengan pengaju refund (`decided_by != requested_by` -> `403 FORBIDDEN`, berlaku bagi `CS` maupun `ADMIN`). | `P0` | `TC-RFD-020..022`, `TC-RFD-028`, `TC-E2E-011` | `API`, `Unit/DB`, `E2E` | `tests/api/specs/08-invoices-and-refunds.spec.ts`, `backend/tests/test_stage_b_defense_proofs.py`, `tests/e2e/specs/02-customer-and-staff-regression.e2e.spec.ts` | `AUTOMATED_B5_2 (PASS — API + E2E)` |

---

## 2. Pemetaan Aturan Implisit Kode (`IMP-01` s/d `IMP-12` di `docs/BUSINESS_RULES.md`)

| ID Aturan | Ringkasan Aturan Implisit & Pertahanan Kode | TC-ID Terpetakan |
|---|---|---|
| **`IMP-01`** | Normalisasi email `strip().lower()` & kebijakan password `8..128` char wajib huruf + angka | `TC-AUT-002`, `TC-AUT-004..006`, `TC-AUT-023` (`02-auth-register-login.spec.ts` — `PASS`) |
| **`IMP-02`** | Anti-enumerasi email *constant-time* `verify_dummy_password()` (`401 AUTH_INVALID_CREDENTIALS` identik) | `TC-AUT-011` (`02-auth-register-login.spec.ts` — `PASS`) |
| **`IMP-03`** | Deteksi pencurian/replay refresh token (`replaced_by_id != null`) mencabut seluruh sesi user | `TC-AUT-020` (`02-auth-register-login.spec.ts` — `PASS`) |
| **`IMP-04`** | Pencabutan sesi saat ganti sandi/`SUSPENDED` & reset lockout saat re-aktivasi `SUSPENDED -> ACTIVE` | `TC-AUT-022`, `TC-AUT-027`, `TC-RBAC-017..018`, `TC-ADM-005`, `TC-E2E-017` |
| **`IMP-05`** | Larangan self-demotion & self-suspension `ADMIN` (`ADR-013`, boleh kelola `ADMIN` lain) | `TC-ADM-002..004` |
| **`IMP-06`** | Pengabaian `unit_price`/`price` dari klien, snapshot harga historis, & penggabungan `product_id` duplikat | `TC-CAT-023`, `TC-ORD-003..004` |
| **`IMP-07`** | Kontrak `customer_id` pada `POST /orders` (`CUSTOMER` -> `403`; `CS`/`ADMIN` wajib isi `CUSTOMER` aktif) | `TC-ORD-007..011`, `TC-E2E-008` |
| **`IMP-08`** | Perbedaan kewajiban header `Idempotency-Key` (wajib di `/pay`, opsional di `/topup` & `/orders`, `1..128` char) | `TC-WLT-015`, `TC-WLT-019`, `TC-ORD-012`, `TC-PAY-001..002` |
| **`IMP-09`** | Diskon `bps` `floor` & siklus order gratis `orders.total == 0` (lunas tanpa attempt/ledger, refund ditolak `422`) | `TC-PRM-001..002`, `TC-PRM-006`, `TC-INV-008`, `TC-RFD-008`, `TC-META-010` |
| **`IMP-10`** | Kuota `promos.used` hanya naik saat `PAID`, kembali `-1` saat refund `APPROVED`, tidak kembali saat `REJECTED` | `TC-PRM-030..034`, `TC-RFD-026` |
| **`IMP-11`** | Hierarki urutan row-lock global anti-deadlock (`Order -> Attempt/Refund -> Promo -> Wallet`) | `TC-WLT-028..029`, `TC-PAY-011`, `TC-PAY-023`, `TC-RFD-026..027` |
| **`IMP-12`** | Imutabilitas bukti forensik `payment_events` (hanya `processed_at` & `processing_result` yang boleh di-update) | `TC-SYS-011..012` (`backend/tests/test_stage_b_defense_proofs.py` — `PASS`) |

---

## 3. Pemetaan Kebutuhan Fungsional (`FR-001` s/d `FR-032` di `docs/SRS_RINGKAS.md`)

| Kode `FR` | Judul Kebutuhan Fungsional | TC-ID Terpetakan | Status |
|---|---|---|---|
| `FR-001` | Pemeriksaan Kesiapan Sistem & Database (`GET /health`) | `TC-SYS-001..002`, `TC-PERF-001` | `AUTOMATED_B4_1 (PASS)` |
| `FR-002` | Identifikasi Versi Build (`GET /version`) | `TC-SYS-003` | `AUTOMATED_B4_1 (PASS)` |
| `FR-003` | Pelacakan `X-Request-Id` & Amplop Error Seragam `{code, message, details}` | `TC-SYS-004..007`, `TC-SYS-013..014`, `TC-RBAC-021..022` | `AUTOMATED_B4_1 (PASS)` |
| `FR-004` | Registrasi Akun Pelanggan (`POST /auth/register`) | `TC-AUT-001..008`, `TC-E2E-018` | `AUTOMATED_B4_2 (PASS)` |
| `FR-005` | Login & Penguncian Akun Brute-Force (`POST /auth/login`) | `TC-AUT-009..018`, `TC-E2E-016` | `AUTOMATED_B4_2 (PASS)` |
| `FR-006` | Rotasi Refresh Token & Deteksi Replay (`POST /auth/refresh`) | `TC-AUT-019..020`, `TC-AUT-025`, `TC-AUT-027`, `TC-AUT-029` | `AUTOMATED_B4_2 (PASS)` |
| `FR-007` | Logout & Pencabutan Sesi (`POST /auth/logout`) | `TC-AUT-021`, `TC-E2E-015`, `TC-E2E-017` | `AUTOMATED_B4_2 (PASS)` |
| `FR-008` | Penggantian Password (`POST /auth/change-password`) | `TC-AUT-022..023`, `TC-E2E-017` | `AUTOMATED_B4_2 (PASS)` |
| `FR-009` | Pembacaan Profil & Penegakan RBAC (`GET /me`, `require_role`) | `TC-AUT-024`, `TC-AUT-026`, `TC-AUT-028`, `TC-AUT-030`, `TC-RBAC-001..022` | `AUTOMATED_B4_5 (PASS)` |
| `FR-010` | Penjelajahan, Pencarian, Filter, & Sort Katalog (`GET /products`) | `TC-CAT-001..002`, `TC-CAT-005..016`, `TC-E2E-019`, `TC-PERF-001..003`, `TC-PERF-005` | `AUTOMATED_B4_2 (PASS)` |
| `FR-011` | Pembacaan Detail Produk (`GET /products/{id}`) | `TC-CAT-003..004`, `TC-E2E-021` | `AUTOMATED_B4_2 (PASS)` |
| `FR-012` | Pengelolaan Produk oleh Admin (`POST`, `PUT`, `DELETE /admin/products*`) | `TC-CAT-017..029`, `TC-RBAC-006`, `TC-E2E-012` | `AUTOMATED_B4_2 (PASS)` |
| `FR-013` | Pembacaan Saldo & Mutasi Wallet (`GET /me/wallet`, `GET /me/ledger`) | `TC-WLT-001`, `TC-WLT-013..014`, `TC-WLT-030`, `TC-RBAC-011..012`, `TC-E2E-020` | `AUTOMATED_B4_3 (PASS)` |
| `FR-014` | Top-Up Saldo Instan & Batas Transaksi/Harian (`POST /wallet/topup`) | `TC-WLT-002..012`, `TC-WLT-015..023`, `TC-E2E-001` | `AUTOMATED_B4_3 (PASS)` |
| `FR-015` | Penguncian Baris Debit Anti-Saldo Negatif | `TC-WLT-024..033`, `TC-E2E-004`, `TC-PERF-004`, `TC-META-006` | `AUTOMATED_B4_3 (PASS)` |
| `FR-016` | Pembuatan Order oleh Customer atau CS Atas Nama Customer (`POST /orders`) | `TC-CAT-025..026`, `TC-ORD-001..014`, `TC-E2E-001..002`, `TC-E2E-008` | `AUTOMATED_B4_4 (PASS)` |
| `FR-017` | Isolasi Pembacaan Daftar & Detail Order (`GET /orders`, `GET /orders/{id}`) | `TC-ORD-015..016`, `TC-RBAC-002`, `TC-RBAC-005`, `TC-RBAC-013`, `TC-E2E-007`, `TC-E2E-020` | `AUTOMATED_B4_5 (PASS)` |
| `FR-018` | Pengajuan Draft, Pembatalan, & Kedaluwarsa Order (`submit`, `cancel`, `run-expiry`) | `TC-ORD-017..018`, `TC-ORD-020..021`, `TC-ORD-032..033`, `TC-ORD-042..052`, `TC-E2E-002`, `TC-E2E-005..006` | `AUTOMATED_B4_4 (PASS)` |
| `FR-019` | Progres Pemenuhan Order oleh Staf (`POST /orders/{id}/status`) | `TC-ORD-022..023`, `TC-ORD-028..030`, `TC-ORD-037..041`, `TC-E2E-008`, `TC-META-012` | `AUTOMATED_B4_4 (PASS)` |
| `FR-020` | Pemasangan & Pelepasan Kode Promo pada Order (`apply-promo`, `DELETE promo`) | `TC-ORD-036`, `TC-PRM-001..007`, `TC-PRM-015..036`, `TC-E2E-003`, `TC-META-007`, `TC-META-010` | `AUTOMATED_B4_4 (PASS)` |
| `FR-021` | Pengelolaan Kode Promo oleh Admin (`/admin/promos*`) | `TC-PRM-008..014`, `TC-PRM-038`, `TC-RBAC-007`, `TC-E2E-012` | `AUTOMATED_B4_4 (PASS)` |
| `FR-022` | Pembayaran Order dengan Saldo Wallet & Idempotency (`POST /orders/{id}/pay`) | `TC-ORD-019`, `TC-ORD-031`, `TC-PAY-001..012`, `TC-E2E-001`, `TC-META-005` | `AUTOMATED_B4_5 (PASS)` |
| `FR-023` | Pemrosesan Webhook Callback HMAC (`POST /payments/callback`) | `TC-PAY-013..025`, `TC-RBAC-020` | `AUTOMATED_B4_5 (PASS)` |
| `FR-024` | Penerbitan Otomatis & Render HTML Invoice (`GET /orders/{id}/invoice`) | `TC-INV-001..008`, `TC-RBAC-004`, `TC-E2E-001`, `TC-E2E-023` | `AUTOMATED_B4_5 (PASS)` |
| `FR-025` | Pengajuan & Pembacaan Refund (`POST /orders/{id}/refund`, `GET /refunds*`) | `TC-ORD-024..025`, `TC-ORD-034..035`, `TC-RFD-001..014`, `TC-RBAC-004..005`, `TC-E2E-009` | `AUTOMATED_B4_5 (PASS)` |
| `FR-026` | Keputusan Approve & Reject Refund (`POST /refunds/{id}/approve`, `/reject`) | `TC-ORD-026..027`, `TC-RFD-015..029`, `TC-E2E-009..011`, `TC-META-009` | `AUTOMATED_B4_5 (PASS)` |
| `FR-027` | Pencarian Direktori Customer untuk Staf (`GET /customers`) | `TC-ADM-001`, `TC-RBAC-009`, `TC-RBAC-013`, `TC-E2E-008` | `AUTOMATED_B4_5 (PASS)` |
| `FR-028` | Manajemen Role & Status Pengguna oleh Admin (`GET/PATCH /admin/users*`) | `TC-ADM-002..009`, `TC-RBAC-008`, `TC-RBAC-010`, `TC-RBAC-017..018`, `TC-E2E-013` | `AUTOMATED_B4_5 (PASS)` |
| `FR-029` | Pembacaan Jejak Audit Immutable (`GET /admin/audit-logs`) | `TC-SYS-010`, `TC-ADM-010..012`, `TC-RBAC-008`, `TC-RBAC-010`, `TC-E2E-013` | `AUTOMATED_B4_5 (PASS)` |
| `FR-030` | Endpoint Determinisme Pengujian (`/test/*`) | `TC-RBAC-014..016`, `TC-META-001..004` | `AUTOMATED_B4_1 (PASS)` |
| `FR-031` | Feature Flag Bug Injection (`BUG_*`) | `TC-META-003..012` | `DESIGNED` |
| `FR-032` | Antarmuka Pengguna Multi-Role Next.js (`16` Rute + BFF `httpOnly` + `LSN-005` + Mobile + A11y + Visual Snapshot) | `TC-RBAC-022`, `TC-E2E-001..024` | `AUTOMATED_B5_2 (PASS — 24/24 Browser E2E)` |

---

## 4. Matriks Pembuktian Mutasi (`Mutation-Proof` `8/8 BUG_*` — Siap Dieksekusi pada Langkah `B7`)

| # | Nama Flag `BUG_*` (`docs/BUG_INJECTION.md`) | Cacat yang Disuntikkan Saat `ON` | Test Penangkap Terdesain (*Primary & Secondary Killers*) | Status Desain | Hasil Eksekusi CI (`B7`) |
|---:|---|---|---|---|---|
| 1 | `BUG_DOUBLE_CHARGE` | Mengabaikan `Idempotency-Key` pada `/orders/{id}/pay` sehingga retry memotong saldo 2x | **Primary:** `TC-PAY-003` (`TC-META-005`)<br>*Secondary:* `TC-PAY-010` | `VERIFIED_B4_5` | `KILLED` (`TC-PAY-003` fails on mutant; CI gate di `B7`) |
| 2 | `BUG_NEGATIVE_BALANCE` | Melepas `SELECT ... FOR UPDATE` & cek saldo di `debit_wallet_in_tx`, merusak `SUM(ledger)` | **Primary:** `TC-WLT-026`, `TC-WLT-027` (`TC-META-006`)<br>*Secondary:* `TC-PERF-004` (`k6 concurrency-pay`) | `VERIFIED_B6` | `KILLED` (`TC-WLT-026` & `TC-WLT-027` API + `TC-PERF-004` k6 exit `99` fail on mutant; CI gate di `B7`) |
| 3 | `BUG_PROMO_EXPIRED_OK` | Melewatkan validasi `[valid_from, valid_to]` sehingga `EXPIRED20` lolos `200 OK` | **Primary:** `TC-PRM-017` (`TC-META-007`)<br>*Secondary:* `TC-PRM-020..021`, `TC-PRM-023`, `TC-E2E-003` | `VERIFIED_B5_2` | `KILLED` (`TC-PRM-017` API & `TC-E2E-003` UI fail on mutant; CI gate di `B7`) |
| 4 | `BUG_IDOR_ORDER` | `GET /orders/{id}` tidak mengecek kepemilikan `order.user_id == current_user.id` | **Primary:** `TC-RBAC-002` (`TC-META-008`)<br>*Secondary:* `TC-E2E-007` | `VERIFIED_B5_1` | `KILLED` (`TC-RBAC-002` API & `TC-E2E-007` UI fail on mutant; CI gate di `B7`) |
| 5 | `BUG_CS_REFUND_LIMIT` | Mengabaikan plafon `CS <= Rp500.000` pada `POST /refunds/{id}/approve` | **Primary:** `TC-RFD-017` (`TC-META-009`)<br>*Secondary:* `TC-E2E-010` | `VERIFIED_B5_2` | `KILLED` (`TC-RFD-017` API & `TC-E2E-010` UI fail on mutant; CI gate di `B7`) |
| 6 | `BUG_WRONG_ROUNDING` | Menghitung diskon `PERCENT` memakai pembulatan ke atas (`ceil`) alih-alih `floor` | **Primary:** `TC-PRM-001`, `TC-PRM-002` (`TC-META-010`) | `VERIFIED_B4_4` | `KILLED` (`TC-PRM-001` fails on mutant; CI gate di `B7`) |
| 7 | `BUG_SLOW_CATALOG` | Query `GET /products` non-sargable + N+1 + `pg_sleep(0.012)` (~`240–300ms` / halaman) | **Primary:** `TC-PERF-001` & `TC-PERF-005` (`k6` threshold `p(95) < 200ms`, `TC-META-011`) | `VERIFIED_B6` | `KILLED` (`TC-PERF-001` smoke `p95=295ms` & `TC-PERF-005` benchmark `p95=286ms` vs `22–24ms` normal, exit `99`; CI gate di `B7`) |
| 8 | `BUG_STATE_SKIP` | Mengizinkan lompatan status langsung `PAID -> COMPLETED` tanpa `PROCESSING` | **Primary:** `TC-ORD-028`, `TC-ORD-041` (`TC-META-012`) | `VERIFIED_B4_4` | `KILLED` (`TC-ORD-028` fails on mutant; CI gate di `B7`) |
