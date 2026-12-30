# Matriks Transisi State (`docs/STATE_TRANSITIONS.md`)

Dokumen ini mendokumentasikan seluruh mesin status (*state machine*) aktual di kode sumber NusaBill berdasarkan [`docs/SPEC.md`](./SPEC.md) Bagian 3, 5, dan 6 serta [`docs/ORDER_STATE_MACHINE.md`](./ORDER_STATE_MACHINE.md), [`docs/PAYMENT_FLOW.md`](./PAYMENT_FLOW.md), dan [`docs/REFUND_RULES.md`](./REFUND_RULES.md) — mencakup **seluruh transisi yang diizinkan** dan **seluruh transisi yang dilarang**:
1. **`OrderStatus`** (`10` status, `11` transisi sah di `ORDER_TRANSITIONS`, `89` pasangan terlarang dalam matriks `10 x 10`).
2. **`PaymentAttemptStatus`** (`7` nilai enum sesuai `SPEC.md` Bagian 6; aturan maju-saja `BR-12` & pembatalan attempt `PENDING` lama `BR-16`).
3. **`RefundStatus`** (`3` status di `refunds`: `REQUESTED`, `APPROVED`, `REJECTED`).

Implementasi terpusat berada di `backend/app/services/order_state.py`, `backend/app/services/order_service.py`, `backend/app/services/payment_service.py`, dan `backend/app/services/refund_service.py`.

---

## 1. Mesin Status Order (`OrderStatus`)

### 1.1 Diagram State Order

```mermaid
stateDiagram-v2
    [*] --> DRAFT: POST /orders (as_draft=true)
    [*] --> PENDING_PAYMENT: POST /orders (default as_draft=false, expires_at = now + 15m)
    DRAFT --> PENDING_PAYMENT: POST /orders/{id}/submit (expires_at = now + 15m)
    DRAFT --> CANCELLED: POST /orders/{id}/cancel
    PENDING_PAYMENT --> PAID: POST /orders/{id}/pay (mode=success / total==0) atau Webhook PAID
    PENDING_PAYMENT --> CANCELLED: POST /orders/{id}/cancel (sebelum expires_at)
    PENDING_PAYMENT --> EXPIRED: clock.now() >= expires_at (15m, BR-04 / run-expiry / real-time guard)
    PAID --> PROCESSING: POST /orders/{id}/status {"status": "PROCESSING"}
    PROCESSING --> COMPLETED: POST /orders/{id}/status {"status": "COMPLETED"}
    PAID --> REFUND_REQUESTED: POST /orders/{id}/refund (<= 7 hari, total > 0)
    COMPLETED --> REFUND_REQUESTED: POST /orders/{id}/refund (<= 7 hari, total > 0)
    REFUND_REQUESTED --> REFUNDED: POST /refunds/{id}/approve
    REFUND_REQUESTED --> REFUND_REJECTED: POST /refunds/{id}/reject
```

### 1.2 Daftar Lengkap `11` Transisi Order yang Diizinkan (`ORDER_TRANSITIONS`)

| # | Dari Status | Ke Status | Pemicu / Endpoint | Aktor yang Diizinkan | Prasyarat & Efek Samping Atomik |
|---:|---|---|---|---|---|
| 1 | `DRAFT` | `PENDING_PAYMENT` | `POST /orders/{id}/submit` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Menetapkan `expires_at = clock.now() + 15 menit` (`900` detik, `BR-04`). |
| 2 | `DRAFT` | `CANCELLED` | `POST /orders/{id}/cancel` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Order dibatalkan tanpa menyentuh saldo maupun kuota promo. |
| 3 | `PENDING_PAYMENT` | `PAID` | `POST /orders/{id}/pay` atau `POST /payments/callback` | `CUSTOMER` (pemilik), `CS`, `ADMIN`, `SYSTEM` | Wajib `clock.now() < expires_at`; mengunci `Order -> Promo -> Wallet` (`FOR UPDATE`), menaikkan `promos.used += 1` (bila ada promo), mendebit `wallets.balance` & mencatat `wallet_ledger` (`PURCHASE`, `-total`, bila `total > 0`), membuat `payment_attempts` (`PAID`, bila `total > 0`), mengisi `paid_at = clock.now()`, dan menerbitkan `invoices` (`NB-YYYYMM-XXXXXX`). |
| 4 | `PENDING_PAYMENT` | `CANCELLED` | `POST /orders/{id}/cancel` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Wajib `clock.now() < expires_at` (bila `clock.now() >= expires_at`, real-time guard mengubah order ke `EXPIRED` lebih dulu lalu menolak cancel dengan `409 INVALID_STATE_TRANSITION`); menggugurkan attempt `PENDING` aktif menjadi `CANCELLED`. |
| 5 | `PENDING_PAYMENT` | `EXPIRED` | `POST /test/run-expiry` **atau** real-time guard saat `pay`/`cancel`/`promo` | `SYSTEM` | Berlaku saat `clock.now() >= expires_at` (`15 menit` sejak masuk `PENDING_PAYMENT`, `BR-04`); attempt `PENDING` aktif ditandai `EXPIRED`. |
| 6 | `PAID` | `PROCESSING` | `POST /orders/{id}/status` (`{"status": "PROCESSING"}`) | `CS`, `ADMIN`, `SYSTEM` *(`CUSTOMER` -> `403 FORBIDDEN`)* | Memulai pemenuhan pesanan digital. |
| 7 | `PROCESSING` | `COMPLETED` | `POST /orders/{id}/status` (`{"status": "COMPLETED"}`) | `CS`, `ADMIN`, `SYSTEM` *(`CUSTOMER` -> `403 FORBIDDEN`)* | Menyelesaikan pemenuhan pesanan. *(Lompat `PAID -> COMPLETED` langsung ditolak `409 INVALID_STATE_TRANSITION`, kecuali saat `BUG_STATE_SKIP` aktif).* |
| 8 | `PAID` | `REFUND_REQUESTED` | `POST /orders/{id}/refund` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Wajib `orders.total > 0` (`422 VALIDATION_ERROR` bila `0`), belum pernah ada baris `refunds` (`uq_refunds_order_id`), dan `clock.now() - paid_at <= 7 hari` inklusif (`604.800` detik, `BR-05`; lewat batas -> `422 REFUND_WINDOW_EXPIRED`); menyisipkan `refunds(status=REQUESTED, amount=orders.total)`. |
| 9 | `COMPLETED` | `REFUND_REQUESTED` | `POST /orders/{id}/refund` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Sama persis dengan transisi #8 (`PAID -> REFUND_REQUESTED`). Dari `PROCESSING` **tidak diizinkan** langsung ke `REFUND_REQUESTED` (`409 INVALID_STATE_TRANSITION`). |
| 10 | `REFUND_REQUESTED` | `REFUNDED` | `POST /refunds/{id}/approve` | `CS` (`amount <= Rp500.000`, `BR-06`), `ADMIN` (tanpa batas); wajib `decided_by != requested_by` (`BR-23`) | `refunds.status = APPROVED`, mengkredit `wallets.balance += amount` + `wallet_ledger` (`REFUND`, `+amount`), mengembalikan kuota promo `promos.used -= 1` (`IMP-10`), menjaga `payment_attempts.status` asli tetap `PAID` (`BR-22`), dan mencatat `audit_logs` (`REFUND_APPROVE`). |
| 11 | `REFUND_REQUESTED` | `REFUND_REJECTED` | `POST /refunds/{id}/reject` | `CS` (tanpa batas nominal), `ADMIN`; wajib `decided_by != requested_by` (`BR-23`) & `reason` non-kosong | `refunds.status = REJECTED` (`decision_reason` terisi), saldo wallet & `promos.used` tidak berubah, mencatat `audit_logs` (`REFUND_REJECT`). Status `REFUND_REJECTED` bersifat **terminal/final** (`SPEC.md` §3 & `BR-05`). |

---

### 1.3 Matriks Lengkap `10 x 10` (`11` Sah vs `89` Terlarang)

Legenda matriks:
- **`OK (<Aktor>)`**: Transisi sah melalui endpoint pemicunya.
- **`X (409)`**: Transisi **dilarang** dan mengembalikan **`409 INVALID_STATE_TRANSITION`** (kecuali dua kasus khusus ber-catatan kaki di bawah).
- **Urutan Evaluasi RBAC vs State:** Jika `CUSTOMER` memanggil endpoint khusus staf (`POST /orders/{id}/status`, `POST /refunds/{id}/approve`, `POST /refunds/{id}/reject`), layer RBAC menolak lebih dulu dengan **`403 FORBIDDEN`** sebelum mengevaluasi tabel transisi. Jika `CUSTOMER` mengakses `order_id` milik customer lain, layer isolasi `BR-07` menolak dengan **`404 NOT_FOUND`**.

| Dari \ Ke | `DRAFT` | `PENDING_PAYMENT` | `PAID` | `PROCESSING` | `COMPLETED` | `CANCELLED` | `EXPIRED` | `REFUND_REQUESTED` | `REFUNDED` | `REFUND_REJECTED` |
|---|---|---|---|---|---|---|---|---|---|---|
| **`DRAFT`** | `X (409)` | **`OK`** (`CUST/CS/ADM`) | `X (409)` | `X (409)` | `X (409)` | **`OK`** (`CUST/CS/ADM`) | `X (409)` | `X (409)` | `X (409)` | `X (409)` |
| **`PENDING_PAYMENT`** | `X (409)` | `X (409)` | **`OK`** (`CUST/CS/ADM/SYS`) | `X (409)` | `X (409)` | **`OK`** (`CUST/CS/ADM`) | **`OK`** (`SYS`) | `X (409)` | `X (409)` | `X (409)` |
| **`PAID`** | `X (409)` | `X (409)` | `X (409)`* | **`OK`** (`CS/ADM/SYS`) | `X (409)` | `X (409)` | `X (409)` | **`OK`** (`CUST/CS/ADM`) | `X (409)` | `X (409)` |
| **`PROCESSING`** | `X (409)` | `X (409)` | `X (409)` | `X (409)` | **`OK`** (`CS/ADM/SYS`) | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` |
| **`COMPLETED`** | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | **`OK`** (`CUST/CS/ADM`) | `X (409)` | `X (409)` |
| **`CANCELLED`** *(Terminal)* | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` |
| **`EXPIRED`** *(Terminal)* | `X (409)` | `X (409)` | `X (409)`*** | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` |
| **`REFUND_REQUESTED`** | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)`** | **`OK`** (`CS<=500k/ADM`) | **`OK`** (`CS/ADM`) |
| **`REFUNDED`** *(Terminal)* | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` |
| **`REFUND_REJECTED`** *(Terminal)* | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` |

*\*Catatan pada `PAID -> PAID`:* Memanggil `POST /orders/{id}/pay` dengan `Idempotency-Key` **baru** saat order sudah `PAID` ditolak `409 INVALID_STATE_TRANSITION`. Mengirim ulang `Idempotency-Key` & payload **yang sama persis** mengembalikan hasil awal secara idempoten (`200 OK`, `BR-02`).
*\*\*Catatan pada `REFUND_REQUESTED -> REFUND_REQUESTED`:* Memanggil `POST /orders/{id}/refund` kedua kalinya saat order sedang `REFUND_REQUESTED` ditolak dengan kode spesifik **`409 REFUND_ALREADY_EXISTS`**; sedangkan memanggilnya setelah `REFUNDED` atau `REFUND_REJECTED` ditolak **`409 INVALID_STATE_TRANSITION`**.
*\*\*\*Catatan pada Webhook Terlambat ke Order `EXPIRED`/`CANCELLED` (`BR-15`):* `POST /orders/{id}/pay` pada order `EXPIRED` ditolak `409 INVALID_STATE_TRANSITION`. Namun jika `POST /payments/callback` (`PAID`, HMAC valid) datang terlambat setelah order `EXPIRED`, endpoint webhook mencatat `AuditLog(LATE_CALLBACK_ON_EXPIRED_ORDER)` & `payment_events`, menjaga order **tetap `EXPIRED`**, dan merespons `200 OK` (`processing_result: "ORDER_NOT_PAYABLE_EXPIRED"`) agar gateway tidak terus me-retry.

### 1.4 Operasi Promo Terikat Status Order (`SPEC.md` Bagian 5)

| Operasi / Endpoint | Status Order yang Mengizinkan | Status Order yang Menolak (`409 INVALID_STATE_TRANSITION`) |
|---|---|---|
| `POST /orders/{id}/apply-promo` | **`DRAFT`** dan **`PENDING_PAYMENT`** *(yang belum melewati `expires_at`)* — memasang promo kedua otomatis menggantikan promo pertama | `PAID`, `PROCESSING`, `COMPLETED`, `CANCELLED`, `EXPIRED` *(termasuk `PENDING_PAYMENT` yang baru saja melewati `expires_at`)*, `REFUND_REQUESTED`, `REFUNDED`, `REFUND_REJECTED` |
| `DELETE /orders/{id}/promo` | **`DRAFT`** dan **`PENDING_PAYMENT`** *(yang belum melewati `expires_at`)* | Seluruh status selain `DRAFT` dan `PENDING_PAYMENT` aktif |

---

## 2. Mesin Status Percobaan Pembayaran (`PaymentAttemptStatus`)

Enum database mendefinisikan `7` nilai sesuai `SPEC.md` Bagian 6: `PENDING`, `AUTHORIZED`, `PAID`, `FAILED`, `EXPIRED`, `CANCELLED`, `REFUNDED` (di Tahap A aktif digunakan: `PENDING`, `PAID`, `FAILED`, `EXPIRED`, `CANCELLED`; `AUTHORIZED` & `REFUNDED` disiapkan untuk kartu/metode eksternal Tahap C, dan saat order `WALLET` direfund pada Tahap A status `payment_attempts` asli tetap `PAID` demi rekonsiliasi `BR-22`).

| Dari Status | Ke Status | Pemicu (`FakeGateway` Mode / Webhook / Order Lifecycle) | Efek pada Order, Wallet, & Kuota Promo |
|---|---|---|---|
| *(Tanpa Attempt — `orders.total == 0`)* | *(Langsung Lunas)* | `POST /orders/{id}/pay` pada order berdiskon 100% (`total == 0`) | Order langsung `PENDING_PAYMENT -> PAID`, `promos.used += 1`, terbit `Invoice` (`total=0`), **tanpa** menyisipkan baris `payment_attempts` atau `wallet_ledger` (`attempt_id = null`, `IMP-09`). |
| *(Baru)* | `PAID` | `POST /orders/{id}/pay` dengan mode `success` (atau `POST /wallet/topup`) | Order `PENDING_PAYMENT -> PAID`, debit `wallet_ledger` (`PURCHASE`, `-total`), `promos.used += 1`, terbit `Invoice`. |
| *(Baru)* | `FAILED` | `POST /orders/{id}/pay` dengan mode `fail` atau `timeout` | Baris `payment_attempts` & `payment_events` tercatat `FAILED` (`200 OK`); saldo, promo, dan status order **tetap `PENDING_PAYMENT`** (bisa dicoba ulang dengan `Idempotency-Key` baru). |
| *(Baru)* | `PENDING` | `POST /orders/{id}/pay` dengan mode `delayed-callback` | Pre-check saldo & promo lolos; baris `payment_attempts` tercatat `PENDING`; saldo belum dipotong; order tetap `PENDING_PAYMENT`. |
| `PENDING` | `CANCELLED` | Memulai `POST /orders/{id}/pay` baru (key baru) pada order yang sama (`BR-16`), atau memanggil `POST /orders/{id}/cancel` | Attempt `PENDING` lama dibatalkan (`CANCELLED`) agar maksimal hanya ada 1 attempt `PENDING` aktif per order. |
| `PENDING` | `PAID` | `POST /payments/callback` (`status = "PAID"`, HMAC valid, order masih `PENDING_PAYMENT` & `< expires_at`) | Mengunci `Order -> Attempt -> Promo -> Wallet`, mendebit saldo, `promos.used += 1`, menerbitkan `Invoice`, dan mengubah attempt serta order menjadi `PAID`. |
| `PENDING` | `FAILED` / `EXPIRED` | `POST /payments/callback` (`status = "FAILED"` / `"EXPIRED"`), atau order kedaluwarsa (`BR-04` / `BR-15`) | Attempt beralih ke `FAILED` atau `EXPIRED`; tidak ada debit saldo. |
| `PAID` / `FAILED` / `EXPIRED` / `CANCELLED` *(Terminal)* | Event duplikat (`provider_event_id` sama) | `POST /payments/callback` dengan `(provider, provider_event_id)` yang sudah pernah diproses (`BR-11`) | Idempoten (`200 OK`, `duplicate: true`), tidak memproses ulang. |
| `PAID` / `FAILED` / `EXPIRED` / `CANCELLED` *(Terminal)* | Event baru berstatus mundur/berbeda | `POST /payments/callback` dengan `provider_event_id` baru pada attempt yang sudah terminal (`BR-12`) | Dicatat di `payment_events` dengan `processing_result = "IGNORED_TERMINAL_<STATUS>"` (`200 OK`); **status attempt tidak pernah mundur**. |

---

## 3. Mesin Status Refund (`RefundStatus`)

Tabel `refunds` di Tahap A memiliki `3` nilai status (`REQUESTED`, `APPROVED`, `REJECTED`) dengan constraint `uq_refunds_order_id` (maksimal 1 baris per order sepanjang siklus hidupnya).

| Dari Status | Ke Status | Pemicu | Aktor & Syarat | Efek Samping Transaksional |
|---|---|---|---|---|
| *(Baru)* | `REQUESTED` | `POST /orders/{id}/refund` | `CUSTOMER` (pemilik), `CS`, `ADMIN`; order `PAID`/`COMPLETED`, `total > 0`, `<= 7 hari` inklusif | Order menjadi `REFUND_REQUESTED`; `refunds.amount = orders.total`, `refund_destination = WALLET`. |
| `REQUESTED` | `APPROVED` | `POST /refunds/{id}/approve` | `CS` (`amount <= Rp500.000`) atau `ADMIN` (tanpa batas); `decided_by != requested_by` (`BR-23`) | Order menjadi `REFUNDED` (final); `wallet_ledger` bertambah `REFUND` (`+amount`); `promos.used -= 1` (bila berpromo); `AuditLog(REFUND_APPROVE)`. |
| `REQUESTED` | `REJECTED` | `POST /refunds/{id}/reject` | `CS` (tanpa batas nominal) atau `ADMIN`; `decided_by != requested_by` (`BR-23`); wajib `reason` | Order menjadi `REFUND_REJECTED` (final); saldo & kuota promo tetap; `AuditLog(REFUND_REJECT)`. |
| `APPROVED` / `REJECTED` *(Terminal)* | `APPROVED` / `REJECTED` | Pemanggilan ulang `/approve` atau `/reject` | `CS` / `ADMIN` | Ditolak **`409 INVALID_STATE_TRANSITION`** (mencegah pengembalian dana ganda). |
