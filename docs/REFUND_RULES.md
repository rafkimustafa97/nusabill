# Invoice & Refund Lifecycle Rules (`docs/REFUND_RULES.md`)

Dokumen ini mendefinisikan aturan bisnis pembuatan faktur otomatis (`invoices`), siklus pengajuan dan keputusan pengembalian dana (`refunds`), batas wewenang role (`BR-06`), *Segregation of Duties* (`BR-23`), jendela waktu inklusif 7 hari (`BR-05`), hierarki penguncian baris anti-deadlock, serta matriks pengujian lengkap untuk Fase 8 (`ADR-004`, `ADR-012`).

---

## 1. Kontrak Endpoint Invoice & Refund

| Method & Path | Role yang Diizinkan | Request Body / Query | Response Sukses | Kemungkinan Error (`code`: HTTP) |
| --- | --- | --- | --- | --- |
| `GET /orders/{id}/invoice` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | — | `200 OK` (`text/html; charset=utf-8` ramah cetak + `X-Content-Type-Options: nosniff`) | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403` akun `SUSPENDED`), `NOT_FOUND` (`404` order milik customer lain `BR-07` atau order belum pernah `PAID`) |
| `POST /orders/{id}/refund` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | `{reason: str}` (`1..1000` karakter non-spasi, wajib) | `201 Created` (`RefundResponse` berstatus `REQUESTED`, `amount = orders.total`, order menjadi `REFUND_REQUESTED`) | `NOT_FOUND` (`404` `BR-07`), `REFUND_ALREADY_EXISTS` (`409` sudah `REFUND_REQUESTED`), `INVALID_STATE_TRANSITION` (`409` status selain `PAID`/`COMPLETED`, termasuk `REFUNDED`/`REFUND_REJECTED`/`PROCESSING`), `REFUND_WINDOW_EXPIRED` (`422` `> 7 hari` sejak `paid_at`), `VALIDATION_ERROR` (`422` `reason` kosong atau `orders.total == 0`) |
| `GET /refunds` | `CUSTOMER`, `CS`, `ADMIN` | Query opsional: `status`, `order_id`, `customer_id`, `page` (`>=1`), `page_size` (`1..100`) | `200 OK` (`RefundListResponse`, urutan `created_at DESC, id DESC`) | `FORBIDDEN` (`403` `CUSTOMER` memfilter `customer_id` user lain), `VALIDATION_ERROR` (`422` parameter paginasi/enum tidak valid) |
| `GET /refunds/{id}` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | — | `200 OK` (`RefundResponse`) | `NOT_FOUND` (`404` tidak ada atau milik customer lain `BR-07`) |
| `POST /refunds/{id}/approve` | `CS`, `ADMIN` | Opsional `{reason?: str}` | `200 OK` (`RefundResponse` berstatus `APPROVED`, order `REFUNDED`, kredit `wallet_ledger` `REFUND`, kuota promo kembali, `AuditLog` `REFUND_APPROVE`) | `FORBIDDEN` (`403` `CUSTOMER`, atau `decided_by == requested_by` `BR-23`), `REFUND_LIMIT_EXCEEDED` (`403` `CS` saat `amount > Rp500.000` `BR-06`), `NOT_FOUND` (`404`), `INVALID_STATE_TRANSITION` (`409` refund sudah `APPROVED`/`REJECTED`) |
| `POST /refunds/{id}/reject` | `CS`, `ADMIN` | Wajib `{reason: str}` (`1..1000` karakter non-spasi) | `200 OK` (`RefundResponse` berstatus `REJECTED`, order `REFUND_REJECTED` final, saldo & kuota promo tetap, `AuditLog` `REFUND_REJECT`) | `FORBIDDEN` (`403` `CUSTOMER`, atau `decided_by == requested_by` `BR-23`), `NOT_FOUND` (`404`), `INVALID_STATE_TRANSITION` (`409` refund sudah diputuskan), `VALIDATION_ERROR` (`422` `reason` kosong) |

---

## 2. Aturan Invoice Otomatis (`NB-YYYYMM-000001`)

1. **Pemicu Pembuatan Atomik:**
   - Baris `invoices` dibuat otomatis di dalam transaksi database yang sama tepat ketika order bertransisi menjadi `PAID` pada **ketiga jalur pembayaran**:
     1. Pembayaran wallet sinkron (`mode = success`, `orders.total > 0`).
     2. Pelunasan diskon promo penuh (`orders.total == 0`).
     3. Penyelesaian callback asinkron (`mode = delayed-callback` -> `POST /payments/callback` berstatus `PAID`).
2. **Format Nomor & Concurrency Safety:**
   - Format: `NB-YYYYMM-XXXXXX` (contoh: `NB-202612-000001`, `NB-202612-000002`), di mana `YYYYMM` mengikuti bulan UTC dari `issued_at = clock.now()`. Nomor kembali ke `000001` saat berganti bulan UTC.
   - Sebelum membaca `MAX(number)` bulan aktif, transaksi memegang `pg_advisory_xact_lock(hashtext('nusabill:invoice_seq:' || yyyymm))` sehingga dua pembayaran paralel di bulan yang sama tidak pernah bentrok pada `uq_invoices_number`.
3. **Keamanan HTML & Selector `data-testid`:**
   - Seluruh nilai dinamis (`full_name`, `email`, `sku`, `product.name`, kode promo, nomor invoice) di-escape menggunakan `html.escape(..., quote=True)` untuk mencegah *Stored XSS*.
   - Elemen kunci pada HTML invoice dilengkapi atribut `data-testid`:
     - `invoice-print-button`, `invoice-document-view`, `invoice-number-text`, `invoice-status-text`, `invoice-customer-name`, `invoice-customer-email`, `invoice-order-id`, `invoice-issued-at`, `invoice-paid-at`, `invoice-row-<SKU>`, `invoice-subtotal-amount`, `invoice-discount-amount`, `invoice-total-amount`.
   - Setelah order berlanjut ke `PROCESSING`, `COMPLETED`, `REFUND_REQUESTED`, `REFUNDED`, atau `REFUND_REJECTED`, dokumen invoice historis tetap dapat diakses dan menampilkan `Status Order` terkini.

---

## 3. Aturan Inti & Hierarki Lock Refund

1. **Nominal Refund Murni Pokok Tagihan (`BR-05`, `BR-21`, `ADR-004`):**
   - `refunds.amount` selalu dihitung server-side sebesar `orders.total` (`subtotal - discount`). Biaya metode pembayaran (`payment_attempts.fee`) tidak pernah direfund.
   - Order dengan `orders.total == 0` tidak dapat diajukan refund (`422 VALIDATION_ERROR`).
2. **Satu Refund Sepanjang Siklus Hidup Order (`ADR-004`):**
   - Tabel `refunds` memiliki `UNIQUE (order_id)`.
   - Saat order sedang `REFUND_REQUESTED`, pengajuan duplikat mengembalikan `409 REFUND_ALREADY_EXISTS`.
   - Setelah keputusan diambil (`REFUNDED` maupun `REFUND_REJECTED`), kedua status bersifat **terminal/final**: pengajuan refund baru ditolak `409 INVALID_STATE_TRANSITION`.
3. **Jendela Waktu 7 Hari Inklusif (`BR-05`, `ADR-012`):**
   - Dievaluasi terhadap `clock.now() - order.paid_at`:
     - `<= 7 hari` (termasuk tepat `7 hari 0 detik` / `604.800` detik): **LOLOS**.
     - `> 7 hari` (mulai `7 hari + 1 detik` / `604.801` detik): **DITOLAK** `422 REFUND_WINDOW_EXPIRED`.
4. **Urutan Penguncian Baris Anti-Deadlock & Efek Samping Atomik:**
   - `approve` dan `reject` selalu mengunci baris dalam urutan tetap:
     **`1. Order (FOR UPDATE)` -> `2. Refund (FOR UPDATE)` -> `3. Promo (FOR UPDATE, bila ada)` -> `4. Wallet (FOR UPDATE, saat approve)`**.
   - Saat `approve`:
     - `orders.status` -> `REFUNDED`, `refunds.status` -> `APPROVED`.
     - `wallets.balance += refund.amount` disertai insert `wallet_ledger` (`type = REFUND`, `amount = +refund.amount`, `ref_type = REFUND`, `ref_id = refund.id`).
     - Jika order memakai promo (`promo_id IS NOT NULL`), `promos.used` dikurangi `1` (`used -= 1`).
     - `payment_attempts.status` asli tetap `PAID` agar rekonsiliasi harian **BR-22** (`attempt PAID == ledger PURCHASE`) tetap konsisten.
     - Mencatat `AuditLog` (`action = "REFUND_APPROVE"`, `before_payload` & `after_payload`).
   - Saat `reject`:
     - Wajib `reason` non-kosong (`decision_reason`).
     - `orders.status` -> `REFUND_REJECTED`, `refunds.status` -> `REJECTED`.
     - Saldo wallet dan kuota promo **tidak berubah**.
     - Mencatat `AuditLog` (`action = "REFUND_REJECT"`, `before_payload` & `after_payload`).

---

## 4. Matriks Pengujian Refund (`Role x Nominal x Status Order x Umur Order -> Hasil`)

### A. Matriks Pengajuan Refund (`POST /orders/{id}/refund`)

| No | Role Pemanggil | Kepemilikan Order | Nominal `orders.total` | Status Order Saat Ini | Umur Sejak `paid_at` | Hasil HTTP & Kode / Status Baru |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `CUSTOMER` | Milik sendiri | `Rp85.000` | `PAID` | `1 jam` | **`201 Created`** -> `refund=REQUESTED`, `order=REFUND_REQUESTED` |
| 2 | `CUSTOMER` | Milik sendiri | `Rp500.000` | `COMPLETED` | `6 hari 23 jam` | **`201 Created`** -> `refund=REQUESTED`, `order=REFUND_REQUESTED` |
| 3 | `CUSTOMER` | Milik sendiri | `Rp100.000` | `COMPLETED` | **Tepat `7 hari 0 detik`** | **`201 Created`** (batas inklusif lolos) |
| 4 | `CUSTOMER` | Milik sendiri | `Rp100.000` | `PAID` | **`7 hari + 1 detik`** | **`422 REFUND_WINDOW_EXPIRED`** |
| 5 | `CS` | Atas nama Customer A | `Rp750.000` | `PAID` | `2 hari` | **`201 Created`** (`requested_by = CS`, `user_id = Customer A`) |
| 6 | `ADMIN` | Atas nama Customer A | `Rp1.200.000` | `COMPLETED` | `3 hari` | **`201 Created`** (`requested_by = ADMIN`, `user_id = Customer A`) |
| 7 | `CUSTOMER` | **Milik Customer lain** | `Rp100.000` | `PAID` | `1 jam` | **`404 NOT_FOUND`** (`BR-07` anti-IDOR) |
| 8 | `CUSTOMER` / `CS` | Milik sendiri / valid | `Rp0` *(promo 100%)* | `PAID` | `10 menit` | **`422 VALIDATION_ERROR`** (order `Rp0` tidak bisa direfund) |
| 9 | `CUSTOMER` / `CS` | Milik sendiri / valid | `Rp100.000` | `DRAFT` | — | **`409 INVALID_STATE_TRANSITION`** |
| 10 | `CUSTOMER` / `CS` | Milik sendiri / valid | `Rp100.000` | `PENDING_PAYMENT` | — | **`409 INVALID_STATE_TRANSITION`** |
| 11 | `CUSTOMER` / `CS` | Milik sendiri / valid | `Rp100.000` | `PROCESSING` | `30 menit` | **`409 INVALID_STATE_TRANSITION`** (hanya `PAID` atau `COMPLETED`) |
| 12 | `CUSTOMER` / `CS` | Milik sendiri / valid | `Rp100.000` | `CANCELLED` / `EXPIRED` | — | **`409 INVALID_STATE_TRANSITION`** |
| 13 | `CUSTOMER` / `CS` | Milik sendiri / valid | `Rp100.000` | `REFUND_REQUESTED` | `1 hari` | **`409 REFUND_ALREADY_EXISTS`** |
| 14 | `CUSTOMER` / `CS` | Milik sendiri / valid | `Rp100.000` | `REFUNDED` | `2 hari` | **`409 INVALID_STATE_TRANSITION`** (status final) |
| 15 | `CUSTOMER` / `CS` | Milik sendiri / valid | `Rp100.000` | `REFUND_REJECTED` | `2 hari` | **`409 INVALID_STATE_TRANSITION`** (status final `ADR-004`) |

### B. Matriks Keputusan Refund (`POST /refunds/{id}/approve` & `POST /refunds/{id}/reject`)

| No | Aksi | Role Pemutus | Pengaju (`requested_by`) | Nominal Refund | Status Refund Saat Ini | Hasil HTTP & Efek Sistem |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `APPROVE` | `CUSTOMER` | Customer sendiri | `Rp100.000` | `REQUESTED` | **`403 FORBIDDEN`** |
| 2 | `REJECT` | `CUSTOMER` | Customer sendiri | `Rp100.000` | `REQUESTED` | **`403 FORBIDDEN`** |
| 3 | `APPROVE` | `CS_1` | Customer A | `Rp100.000` | `REQUESTED` | **`200 OK`** -> `APPROVED`, `order=REFUNDED`, kredit saldo `+100.000`, `promo.used -= 1`, `AuditLog(REFUND_APPROVE)` |
| 4 | `APPROVE` | `CS_1` | Customer A | **Tepat `Rp500.000`** | `REQUESTED` | **`200 OK`** -> `APPROVED` (tepat di batas maksimum CS `BR-06`) |
| 5 | `APPROVE` | `CS_1` | Customer A | **`Rp500.001`** | `REQUESTED` | **`403 REFUND_LIMIT_EXCEEDED`** (order tetap `REFUND_REQUESTED`, saldo tetap) |
| 6 | `APPROVE` | `ADMIN_1` | Customer A | **`Rp500.001`** / `Rp5.000.000` | `REQUESTED` | **`200 OK`** -> `APPROVED` (Admin tanpa batas nominal) |
| 7 | `REJECT` *(dengan `reason`)* | `CS_1` | Customer A | **`Rp500.001`** / `Rp1.000.000` | `REQUESTED` | **`200 OK`** -> `REJECTED`, `order=REFUND_REJECTED`, saldo tetap, `AuditLog(REFUND_REJECT)` (`ADR-012`) |
| 8 | `REJECT` *(tanpa / kosong `reason`)* | `CS_1` / `ADMIN_1` | Customer A | `Rp100.000` | `REQUESTED` | **`422 VALIDATION_ERROR`** |
| 9 | `APPROVE` | **`CS_1`** | **`CS_1` sendiri** | `Rp100.000` | `REQUESTED` | **`403 FORBIDDEN`** (`BR-23` *Segregation of Duties*) |
| 10 | `REJECT` | **`CS_1`** | **`CS_1` sendiri** | `Rp100.000` | `REQUESTED` | **`403 FORBIDDEN`** (`BR-23` *Segregation of Duties*) |
| 11 | `APPROVE` | **`CS_2`** | `CS_1` | `Rp100.000` | `REQUESTED` | **`200 OK`** -> `APPROVED` (staf berbeda lolos `BR-23`) |
| 12 | `APPROVE` | **`ADMIN_1`** | **`ADMIN_1` sendiri** | `Rp600.000` | `REQUESTED` | **`403 FORBIDDEN`** (`BR-23` berlaku juga bagi Admin) |
| 13 | `APPROVE` | **`ADMIN_2`** | `ADMIN_1` | `Rp600.000` | `REQUESTED` | **`200 OK`** -> `APPROVED` |
| 14 | `APPROVE` / `REJECT` | `CS_1` / `ADMIN_1` | Customer A | `Rp100.000` | Sudah `APPROVED` / `REJECTED` | **`409 INVALID_STATE_TRANSITION`** (mencegah *double refund*) |
