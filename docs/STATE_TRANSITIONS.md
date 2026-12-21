# Matriks Transisi State (STATE_TRANSITIONS) — NusaBill (Tahap A)

Dokumen ini mendokumentasikan seluruh mesin status (*state machine*) di kode sumber NusaBill beserta **seluruh transisi yang diizinkan** dan **seluruh transisi yang dilarang** untuk:
1. **`OrderStatus`** (`10` status, `11` transisi sah, `89` pasangan transisi terlarang dalam matriks `10 x 10`).
2. **`PaymentAttemptStatus`** (`5` status di enum DB, `4` aktif di Tahap A).
3. **`RefundStatus`** (`3` status di Tahap A; `REFUND_PENDING` & `REFUND_FAILED` dicadangkan untuk Tahap C).

Implementasi terpusat berada di `backend/app/services/order_state.py`, `backend/app/services/payment_service.py`, dan `backend/app/services/refund_service.py`.

---

## 1. Mesin Status Order (`OrderStatus`)

### 1.1 Diagram State Order

```mermaid
stateDiagram-v2
    [*] --> DRAFT: POST /orders
    DRAFT --> PENDING_PAYMENT: POST /orders/{id}/submit
    DRAFT --> CANCELLED: POST /orders/{id}/cancel
    PENDING_PAYMENT --> PAID: Pay sukses / Callback PAID / Total Rp 0
    PENDING_PAYMENT --> CANCELLED: POST /orders/{id}/cancel
    PENDING_PAYMENT --> EXPIRED: POST /test/run-expiry (expires_at <= now)
    PAID --> PROCESSING: POST /orders/{id}/status
    PROCESSING --> COMPLETED: POST /orders/{id}/status
    PAID --> REFUND_REQUESTED: POST /orders/{id}/refund
    COMPLETED --> REFUND_REQUESTED: POST /orders/{id}/refund
    REFUND_REQUESTED --> REFUNDED: POST /refunds/{id}/approve
    REFUND_REQUESTED --> REFUND_REJECTED: POST /refunds/{id}/reject
```

### 1.2 Daftar Lengkap `11` Transisi Order yang Diizinkan

| # | Dari Status | Ke Status | Pemicu / Endpoint | Aktor yang Diizinkan (`ORDER_TRANSITIONS`) | Prasyarat & Efek Samping Atomik |
|---:|---|---|---|---|---|
| 1 | `DRAFT` | `PENDING_PAYMENT` | `POST /orders/{id}/submit` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Re-validasi promo (kuota, periode, `min_subtotal`), mengunci `expires_at = clock.now() + 30m`, mencatat `audit_logs` (`ORDER_SUBMITTED`). |
| 2 | `DRAFT` | `CANCELLED` | `POST /orders/{id}/cancel` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Tidak ada saldo yang didebit; mencatat `audit_logs` (`ORDER_CANCELLED`). |
| 3 | `PENDING_PAYMENT` | `PAID` | `POST /orders/{id}/pay` atau `POST /payments/callback` | `CUSTOMER` (pemilik), `CS`, `ADMIN`, `SYSTEM` | Validasi `expires_at > now` (untuk `/pay`), set `paid_at = now`, increment `promos.used_count += 1` (dengan cek kuota `FOR UPDATE`), debit `wallet_ledger` (`ORDER_PAYMENT`, bila `total > 0` & metode `WALLET`), terbitkan `invoices` (`INV-YYYYMMDD-NNNNNN`), catat `audit_logs` (`ORDER_PAID`). |
| 4 | `PENDING_PAYMENT` | `CANCELLED` | `POST /orders/{id}/cancel` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Semua `payment_attempts` yang masih `INITIATED`/`PENDING` diubah ke `EXPIRED` (kecuali bila `BUG_CANCEL_AFTER_PAY_RACE` aktif); tidak mengubah `promos.used_count`. |
| 5 | `PENDING_PAYMENT` | `EXPIRED` | `POST /test/run-expiry` (atau job expiry) | `SYSTEM` | Hanya untuk order `PENDING_PAYMENT` dengan `expires_at <= clock.now()`; menggugurkan `payment_attempts` aktif ke `EXPIRED`; mencatat `audit_logs` (`ORDER_EXPIRED`). |
| 6 | `PAID` | `PROCESSING` | `POST /orders/{id}/status` (`{"status": "PROCESSING"}`) | `CS`, `ADMIN`, `SYSTEM` (`CUSTOMER` -> `403 FORBIDDEN`) | Mencatat `audit_logs` (`ORDER_STATUS_CHANGED`). |
| 7 | `PROCESSING` | `COMPLETED` | `POST /orders/{id}/status` (`{"status": "COMPLETED"}`) | `CS`, `ADMIN`, `SYSTEM` (`CUSTOMER` -> `403 FORBIDDEN`) | Mencatat `audit_logs` (`ORDER_STATUS_CHANGED`). |
| 8 | `PAID` | `REFUND_REQUESTED` | `POST /orders/{id}/refund` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Wajib `total > 0`, belum pernah ada baris `refunds` (`uq_refunds_order_id`), dan `clock.now() - paid_at <= 7 hari` inklusif (`BR-19`); membuat baris `refunds` berstatus `REQUESTED`. |
| 9 | `COMPLETED` | `REFUND_REQUESTED` | `POST /orders/{id}/refund` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Sama dengan transisi #8 (`PAID -> REFUND_REQUESTED`). Perhatikan bahwa dari `PROCESSING` **tidak bisa** langsung ke `REFUND_REQUESTED`. |
| 10 | `REFUND_REQUESTED` | `REFUNDED` | `POST /refunds/{id}/approve` | `CS` (`amount <= Rp 500.000`), `ADMIN` (tanpa batas); wajib `decided_by != requested_by` (`BR-23`) | Mengubah `refunds.status = APPROVED`, mengkredit `wallet_ledger` (`REFUND`, `+order.total`), update `wallets.balance`, mencatat `audit_logs` (`REFUND_APPROVED`). |
| 11 | `REFUND_REQUESTED` | `REFUND_REJECTED` | `POST /refunds/{id}/reject` | `CS` (tanpa batas nominal), `ADMIN`; wajib `decided_by != requested_by` (`BR-23`) & `reason` tidak kosong | Mengubah `refunds.status = REJECTED`, tidak menyentuh saldo wallet, mencatat `audit_logs` (`REFUND_REJECTED`). |

---

### 1.3 Matriks Lengkap `10 x 10` (`Allowed` vs `Forbidden`)

Legenda sel matriks:
- **`OK (<Aktor>)`**: Transisi diizinkan bila dipanggil lewat endpoint pemicunya oleh aktor yang sah.
- **`X (409)`**: Transisi **dilarang oleh mesin status** (`409 INVALID_STATE_TRANSITION`), termasuk transisi ke status yang sama (*self-transition*, kecuali perilaku idempoten khusus pada webhook `POST /payments/callback` atau replay `Idempotency-Key` yang sama pada `/pay`).
- **Catatan Role vs State:** Bila `CUSTOMER` memanggil endpoint khusus staf (`POST /orders/{id}/status`, `POST /refunds/{id}/approve`, `POST /refunds/{id}/reject`), dependency RBAC menolak lebih dulu dengan **`403 FORBIDDEN`** sebelum mengevaluasi state. Bila aktor sudah berwenang pada endpoint tetapi pasangan `(from_status, to_status)` bertanda `X (409)`, `validate_order_transition` selalu melempar **`409 INVALID_STATE_TRANSITION`** dengan `details: {order_id, current_status, target_status}`.

| Dari \ Ke | `DRAFT` | `PENDING_PAYMENT` | `PAID` | `PROCESSING` | `COMPLETED` | `CANCELLED` | `EXPIRED` | `REFUND_REQUESTED` | `REFUNDED` | `REFUND_REJECTED` |
|---|---|---|---|---|---|---|---|---|---|---|
| **`DRAFT`** | `X (409)` | **`OK`** (`CUST/CS/ADM`) | `X (409)` | `X (409)` | `X (409)` | **`OK`** (`CUST/CS/ADM`) | `X (409)` | `X (409)` | `X (409)` | `X (409)` |
| **`PENDING_PAYMENT`** | `X (409)` | `X (409)` | **`OK`** (`CUST/CS/ADM/SYS`) | `X (409)` | `X (409)` | **`OK`** (`CUST/CS/ADM`) | **`OK`** (`SYS`) | `X (409)` | `X (409)` | `X (409)` |
| **`PAID`** | `X (409)` | `X (409)` | `X (409)`* | **`OK`** (`CS/ADM/SYS`) | `X (409)` | `X (409)` | `X (409)` | **`OK`** (`CUST/CS/ADM`) | `X (409)` | `X (409)` |
| **`PROCESSING`** | `X (409)` | `X (409)` | `X (409)` | `X (409)` | **`OK`** (`CS/ADM/SYS`) | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` |
| **`COMPLETED`** | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | **`OK`** (`CUST/CS/ADM`) | `X (409)` | `X (409)` |
| **`CANCELLED`** *(Terminal)* | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` |
| **`EXPIRED`** *(Terminal)* | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` |
| **`REFUND_REQUESTED`** | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | **`OK`** (`CS<=500k/ADM`) | **`OK`** (`CS/ADM`) |
| **`REFUNDED`** *(Terminal)* | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` |
| **`REFUND_REJECTED`** *(Terminal)* | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)` | `X (409)`** | `X (409)` | `X (409)` |

*\*Catatan pada `PAID -> PAID`:* Memanggil `POST /orders/{id}/pay` dengan `Idempotency-Key` **baru** saat order sudah `PAID` ditolak dengan `409 INVALID_STATE_TRANSITION`. Namun mengirim ulang `Idempotency-Key` **yang sama persis** mengembalikan hasil attempt awal (`200`), dan duplikat webhook `POST /payments/callback` untuk attempt yang sudah `PAID` diabaikan secara idempoten (`200`, `duplicate: true`).
*\*\*Catatan pada `REFUND_REJECTED`:* Order yang refund-nya sudah ditolak bersifat terminal untuk refund; upaya mengajukan refund kedua ditolak baik oleh state machine (`409 INVALID_STATE_TRANSITION`) maupun keunikan `uq_refunds_order_id` (`409 REFUND_ALREADY_EXISTS`).

### 1.4 Aksi Mutasi Non-Transisi yang Terikat Status Order

| Aksi / Endpoint | Status Order yang Mengizinkan | Status Order yang Menolak (`409 INVALID_STATE_TRANSITION`) |
|---|---|---|
| `POST /orders/{id}/apply-promo` | Hanya `DRAFT` | Semua status selain `DRAFT` (`PENDING_PAYMENT`, `PAID`, dst.) |
| `DELETE /orders/{id}/promo` | Hanya `DRAFT` | Semua status selain `DRAFT` |

---

## 2. Mesin Status Percobaan Pembayaran (`PaymentAttemptStatus`)

Enum database mendefinisikan `5` nilai: `INITIATED`, `PENDING`, `PAID`, `FAILED`, `EXPIRED` (di Tahap A dengan metode sinkron/semi-sinkron `WALLET` + fake gateway 4 mode, percobaan yang menunggu callback dibuat pada status `INITIATED`; nilai `PENDING` disiapkan untuk metode asinkron VA/QRIS/e-Wallet di Tahap C).

| Dari Status | Ke Status | Pemicu | Efek pada Order & Wallet |
|---|---|---|---|
| *(Baru)* | `PAID` | `POST /orders/{id}/pay` saat `order.total == 0` **ATAU** `FakeGatewayMode == SUCCESS` | Order langsung transisi `PENDING_PAYMENT -> PAID`, debit wallet (bila `total > 0`), terbitkan invoice. |
| *(Baru)* | `FAILED` | `POST /orders/{id}/pay` saat `FakeGatewayMode == FAILED` | Baris `payment_attempts` tersimpan dengan `status = FAILED` (`200 OK`); order **tetap `PENDING_PAYMENT`** sehingga user dapat mencoba bayar ulang dengan `Idempotency-Key` baru. |
| *(Baru)* | `INITIATED` | `POST /orders/{id}/pay` saat `FakeGatewayMode in {TIMEOUT, DELAYED}` | Baris `payment_attempts` tersimpan `INITIATED`; saldo wallet belum didebit; order tetap `PENDING_PAYMENT` menunggu callback atau retry. |
| `INITIATED` (`/`PENDING`) | `PAID` | `POST /payments/callback` dengan `status = "PAID"` & HMAC valid | Bila order masih `PENDING_PAYMENT`: memfinalisasi debit wallet, kuota promo, invoice, dan transisi order ke `PAID`. Bila order sudah `CANCELLED`/`EXPIRED`: ditolak `409 INVALID_STATE_TRANSITION` (kecuali bila `BUG_CANCEL_AFTER_PAY_RACE` aktif). |
| `INITIATED` (`/`PENDING`) | `FAILED` | `POST /payments/callback` dengan `status = "FAILED"` & HMAC valid | Attempt menjadi `FAILED`; order tetap `PENDING_PAYMENT`. |
| `INITIATED` (`/`PENDING`) | `EXPIRED` | `POST /payments/callback` (`status = "EXPIRED"`), `POST /orders/{id}/cancel`, atau `POST /test/run-expiry` | Attempt digugurkan ke `EXPIRED`; tidak ada debit saldo. |
| `PAID` / `FAILED` / `EXPIRED` *(Terminal)* | Status yang sama via callback duplikat | `POST /payments/callback` (replay event yang sama) | Idempoten (`200 OK`, `duplicate: true`), tidak ada mutasi ganda. |
| `PAID` / `FAILED` / `EXPIRED` *(Terminal)* | Status terminal **berbeda** (mis. `FAILED -> PAID` atau `PAID -> FAILED`) | `POST /payments/callback` | Ditolak `409 INVALID_STATE_TRANSITION`. |

---

## 3. Mesin Status Refund (`RefundStatus`)

Di Tahap A, seluruh pengembalian dana dikreditkan secara instan ke wallet dalam transaksi persetujuan (`APPROVED`), sehingga hanya `3` status yang aktif digunakan (`REQUESTED`, `APPROVED`, `REJECTED`). Dua status tambahan pada enum DB (`REFUND_PENDING`, `REFUND_FAILED`) dicadangkan untuk alur refund asinkron ke metode pembayaran non-wallet di Tahap C.

| Dari Status | Ke Status | Pemicu | Aktor & Syarat | Efek Samping |
|---|---|---|---|---|
| *(Baru)* | `REQUESTED` | `POST /orders/{id}/refund` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Order berubah dari `PAID`/`COMPLETED` menjadi `REFUND_REQUESTED`; `amount` dikunci sebesar `order.total`. |
| `REQUESTED` | `APPROVED` | `POST /refunds/{id}/approve` | `CS` (`amount <= Rp 500.000`) atau `ADMIN`; `decided_by != requested_by` | Order menjadi `REFUNDED`; `wallet_ledger` bertambah entri `REFUND` (`+amount`); `decided_by` & `decided_at` terisi. |
| `REQUESTED` | `REJECTED` | `POST /refunds/{id}/reject` | `CS` atau `ADMIN`; `decided_by != requested_by`; `reason` wajib | Order menjadi `REFUND_REJECTED`; saldo tidak berubah; `decided_by`, `decided_at`, & `reason` terisi. |
| `APPROVED` / `REJECTED` *(Terminal)* | `APPROVED` / `REJECTED` | Pemanggilan ulang `/approve` atau `/reject` | Siapa pun (`CS`/`ADMIN`) | Ditolak `409 INVALID_STATE_TRANSITION` (`details: {refund_id, current_status, target_status}`). |
