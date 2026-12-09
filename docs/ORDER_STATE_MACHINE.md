# Order State Machine & Rules (`docs/ORDER_STATE_MACHINE.md`)

Dokumen ini mendefinisikan state machine terpusat NusaBill (`backend/app/services/order_state.py`), diagram status, tabel transisi eksplisit, isolasi kepemilikan (`BR-07`), kedaluwarsa otomatis 15 menit (`BR-04`), dan kontrak endpoint order (Fase 5 / `ADR-009`).

---

## 1. Diagram State Machine (Mermaid)

Seluruh transisi didefinisikan di **satu tempat** (`ORDER_TRANSITIONS` di `app/services/order_state.py`). Segala transisi di luar panah di bawah ini langsung ditolak dengan **`409 INVALID_STATE_TRANSITION`**.

```mermaid
stateDiagram-v2
    [*] --> DRAFT : POST /orders (as_draft=true)
    [*] --> PENDING_PAYMENT : POST /orders (default as_draft=false)

    DRAFT --> PENDING_PAYMENT : POST /orders/{id}/submit
    DRAFT --> CANCELLED : POST /orders/{id}/cancel

    PENDING_PAYMENT --> PAID : POST /orders/{id}/pay (atau webhook PAID)
    PENDING_PAYMENT --> CANCELLED : POST /orders/{id}/cancel
    PENDING_PAYMENT --> EXPIRED : Otomatis >= 15 menit (BR-04 / /test/run-expiry)

    PAID --> PROCESSING : POST /orders/{id}/status {PROCESSING}
    PROCESSING --> COMPLETED : POST /orders/{id}/status {COMPLETED}

    PAID --> REFUND_REQUESTED : POST /orders/{id}/refund (Fase 8)
    COMPLETED --> REFUND_REQUESTED : POST /orders/{id}/refund (Fase 8)

    REFUND_REQUESTED --> REFUNDED : POST /refunds/{id}/approve (Fase 8)
    REFUND_REQUESTED --> REFUND_REJECTED : POST /refunds/{id}/reject (Fase 8)

    CANCELLED --> [*]
    EXPIRED --> [*]
    REFUNDED --> [*]
    REFUND_REJECTED --> [*]
```

---

## 2. Tabel Transisi Eksplisit (`ORDER_TRANSITIONS`)

| No | Dari Status (`from_status`) | Ke Status (`to_status`) | Aktor yang Boleh | Pemicu / Endpoint | Syarat & Efek Samping Transaksional |
| --- | --- | --- | --- | --- | --- |
| 1 | `DRAFT` | `PENDING_PAYMENT` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | `POST /orders/{id}/submit` | Menetapkan `expires_at = clock.now() + 15 menit`. |
| 2 | `DRAFT` | `CANCELLED` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | `POST /orders/{id}/cancel` | Order dibatalkan sebelum masuk antrean bayar; saldo tidak tersentuh. |
| 3 | `PENDING_PAYMENT` | `PAID` | `CUSTOMER` (pemilik), `CS`, `ADMIN`, `SYSTEM` | `POST /orders/{id}/pay` *(+ callback Fase 7)* | `clock.now() < expires_at`; saldo wallet pemilik `>= orders.total` (`409 INSUFFICIENT_BALANCE` bila kurang, status tetap `PENDING_PAYMENT`); membuat `payment_attempts` (`PAID`), mendebit `wallets` + `wallet_ledger` (`PURCHASE`), mengisi `paid_at = clock.now()`. |
| 4 | `PENDING_PAYMENT` | `CANCELLED` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | `POST /orders/{id}/cancel` | `clock.now() < expires_at` (bila sudah lewat `expires_at`, order ditransisikan ke `EXPIRED` lebih dulu dan cancel ditolak `409 INVALID_STATE_TRANSITION`). |
| 5 | `PENDING_PAYMENT` | `EXPIRED` | `SYSTEM` | `run_order_expiry_job()` / `POST /test/run-expiry` / guard real-time saat `pay`/`cancel` | `clock.now() >= expires_at` (15 menit berlalu sejak masuk `PENDING_PAYMENT`, **BR-04**). |
| 6 | `PAID` | `PROCESSING` | `CS`, `ADMIN`, `SYSTEM` | `POST /orders/{id}/status` `{"status": "PROCESSING"}` | Memulai proses pemenuhan produk digital setelah pembayaran lunas. |
| 7 | `PROCESSING` | `COMPLETED` | `CS`, `ADMIN`, `SYSTEM` | `POST /orders/{id}/status` `{"status": "COMPLETED"}` | Produk digital selesai diserahkan. *(Lompatan langsung `PAID -> COMPLETED` dilarang `409 INVALID_STATE_TRANSITION`!).* |
| 8 | `PAID` | `REFUND_REQUESTED` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | `POST /orders/{id}/refund` *(diaktifkan Fase 8)* | Umur sejak `paid_at` `<= 7 hari` (**BR-05**), belum pernah ada refund sebelumnya. |
| 9 | `COMPLETED` | `REFUND_REQUESTED` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | `POST /orders/{id}/refund` *(diaktifkan Fase 8)* | Umur sejak `paid_at` `<= 7 hari` (**BR-05**), belum pernah ada refund sebelumnya. |
| 10 | `REFUND_REQUESTED` | `REFUNDED` | `CS`, `ADMIN` | `POST /refunds/{id}/approve` *(diaktifkan Fase 8)* | `CS` maks `Rp500.000` (**BR-06**), `decided_by != requested_by` (**BR-23**); kredit kembali `orders.total` ke saldo + kembalikan kuota promo + catat `audit_logs`. |
| 11 | `REFUND_REQUESTED` | `REFUND_REJECTED` | `CS`, `ADMIN` | `POST /refunds/{id}/reject` *(diaktifkan Fase 8)* | Wajib `decision_reason`, `decided_by != requested_by` (**BR-23**); status bersifat **terminal/final** (`ADR-004`). |

### Status Terminal (Final — Tidak Memiliki Transisi Keluar)
- `CANCELLED`
- `EXPIRED`
- `REFUNDED`
- `REFUND_REJECTED` *(Pengajuan refund ulang pada order `REFUND_REJECTED` ditolak `409 INVALID_STATE_TRANSITION`).*

---

## 3. Aturan Keamanan, Harga Server-Side, & Concurrency

1. **Isolasi Kepemilikan (`BR-07`):**
   - `CUSTOMER` hanya melihat order miliknya pada `GET /orders`.
   - Jika `CUSTOMER` mengakses `GET /orders/{id}`, `/submit`, `/pay`, atau `/cancel` untuk `order_id` milik customer lain, server mengembalikan **`404 NOT_FOUND`** (bukan `403`, untuk mencegah enumerasi ID order).
   - `CS` dan `ADMIN` dapat melihat semua order dan membuat order atas nama customer menggunakan field `customer_id` (`created_by` mencatat ID staf pembuat, sedangkan `user_id` tetap ID customer pemilik order).
2. **Harga 100% Server-Side:**
   - Payload `items` pada `POST /orders` mengabaikan nilai `unit_price` / `price` apa pun yang dikirim client dan selalu mengambil `products.price` dari produk `active = true` di PostgreSQL.
   - Rumus tagihan pokok order: `orders.total = subtotal - discount` (`ADR-004`).
3. **Urutan Lock Anti-Deadlock pada Pembayaran:**
   - `POST /orders/{id}/pay` selalu mengunci baris dalam urutan tetap: **`1. Order (FOR UPDATE)` -> `2. Wallet pemilik order (FOR UPDATE)`**.
   - Jika dua request paralel mencoba membayar order yang sama dengan key berbeda, request kedua akan menunggu lock `Order` selesai, melihat status sudah `PAID`, lalu gagal bersih dengan **`409 INVALID_STATE_TRANSITION`** tanpa pernah memotong saldo dua kali.
