# Entity-Relationship Diagram, Constraints & Indexes (`docs/ERD.md`)

Dokumen ini mendokumentasikan skema database NusaBill (14 tabel di migrasi `0001_initial_schema`), relasi antar entitas, konvensi satuan uang & basis points (`bps`), daftar constraint/trigger PostgreSQL beserta bug bisnis yang dicegahnya, serta daftar lengkap indeks database.

---

## 1. Diagram Entity-Relationship (Mermaid)

```mermaid
erDiagram
    users ||--o| wallets : "owns 1 wallet"
    users ||--o{ refresh_tokens : "has sessions"
    users ||--o{ orders : "owns orders (user_id)"
    users ||--o{ orders : "creates orders (created_by)"
    users ||--o{ payment_attempts : "initiates"
    users ||--o{ refunds : "requests / decides"
    users ||--o{ audit_logs : "performs actions"

    refresh_tokens ||--o| refresh_tokens : "rotates to (replaced_by_id)"

    wallets ||--o{ wallet_ledger : "records immutable movements"

    products ||--o{ order_items : "referenced in"
    promos ||--o{ orders : "applied to"

    orders ||--|{ order_items : "contains"
    orders ||--o{ payment_attempts : "paid via"
    orders ||--o| invoices : "generates 1 invoice"
    orders ||--o| refunds : "has at most 1 refund"

    payment_attempts ||--o{ payment_events : "receives gateway events"

    users {
        uuid id PK
        varchar email "UNIQUE lower(email)"
        varchar password_hash
        varchar full_name
        user_role_enum role "CUSTOMER | CS | ADMIN"
        user_status_enum status "ACTIVE | SUSPENDED"
        int failed_login_count "CHECK >= 0"
        timestamptz locked_until
        timestamptz created_at
        timestamptz updated_at
    }

    refresh_tokens {
        uuid id PK
        uuid user_id FK
        varchar token_hash "UNIQUE"
        timestamptz expires_at
        timestamptz revoked_at
        uuid replaced_by_id FK
        timestamptz created_at
    }

    wallets {
        uuid id PK
        uuid user_id FK "UNIQUE"
        bigint balance "CHECK >= 0 (Rupiah)"
        timestamptz created_at
        timestamptz updated_at
    }

    wallet_ledger {
        uuid id PK
        uuid wallet_id FK
        ledger_type_enum type "TOPUP | PURCHASE | REFUND | ADJUSTMENT"
        bigint amount "Positif=Kredit, Negatif=Debit"
        ledger_ref_type_enum ref_type "PAYMENT_ATTEMPT | ORDER | REFUND"
        uuid ref_id
        varchar description
        timestamptz created_at
    }

    products {
        uuid id PK
        varchar sku "UNIQUE"
        varchar name
        text description
        product_category_enum category "DATA | PULSA | VOUCHER"
        bigint price "CHECK > 0 (Rupiah)"
        int validity_days "CHECK > 0"
        boolean active
        timestamptz created_at
        timestamptz updated_at
    }

    promos {
        uuid id PK
        varchar code "UNIQUE lower(code)"
        discount_type_enum discount_type "PERCENT | FIXED"
        bigint value "PERCENT=bps(1..10000), FIXED=Rupiah(>0)"
        bigint max_discount "Nullable, CHECK > 0"
        bigint min_spend "CHECK >= 0"
        int quota "CHECK >= 0"
        int used "CHECK 0 <= used <= quota"
        timestamptz valid_from
        timestamptz valid_to "CHECK valid_to > valid_from"
        boolean active
        timestamptz created_at
        timestamptz updated_at
    }

    orders {
        uuid id PK
        uuid user_id FK
        uuid created_by FK
        order_status_enum status
        bigint subtotal "Rupiah >= 0"
        bigint discount "Rupiah >= 0, <= subtotal"
        bigint total "CHECK total = subtotal - discount"
        uuid promo_id FK
        timestamptz expires_at
        timestamptz paid_at
        varchar idempotency_key "UNIQUE(user_id, idempotency_key)"
        timestamptz created_at
        timestamptz updated_at
    }

    order_items {
        uuid id PK
        uuid order_id FK
        uuid product_id FK
        int qty "CHECK > 0"
        bigint unit_price "CHECK > 0 (Rupiah)"
        timestamptz created_at
        timestamptz updated_at
    }

    payment_method_config {
        uuid id PK
        payment_method_type_enum method_type
        varchar channel "UNIQUE(method_type, channel)"
        boolean active
        bigint min_amount "CHECK >= 0"
        bigint max_amount "CHECK >= min_amount"
        int expires_in_seconds "CHECK > 0"
        fee_type_enum fee_type "NONE | FLAT | PERCENT"
        bigint fee_value "NONE=0, FLAT=Rupiah, PERCENT=bps(0..10000)"
        timestamptz created_at
        timestamptz updated_at
    }

    payment_attempts {
        uuid id PK
        payment_purpose_enum purpose "ORDER | TOPUP"
        uuid order_id FK "Required iff purpose=ORDER"
        uuid user_id FK
        payment_method_type_enum method_type
        varchar channel
        payment_provider_enum provider "FAKE | MIDTRANS | XENDIT"
        varchar provider_ref
        bigint amount "Gross = pokok + fee, CHECK amount > fee"
        bigint fee "CHECK >= 0 (Rupiah)"
        bigint paid_amount "Nullable, CHECK >= 0 (Rupiah diterima)"
        payment_attempt_status_enum status
        timestamptz expires_at
        timestamptz paid_at
        varchar idempotency_key "UNIQUE(user_id, idempotency_key)"
        jsonb request_payload
        jsonb response_payload
        timestamptz created_at
        timestamptz updated_at
    }

    payment_events {
        uuid id PK
        uuid attempt_id FK "Nullable for unknown events"
        payment_provider_enum provider
        varchar provider_event_id "UNIQUE(provider, provider_event_id)"
        varchar event_type
        bigint amount "Nullable, CHECK >= 0"
        jsonb raw_payload
        boolean signature_valid
        timestamptz received_at
        timestamptz processed_at
        varchar processing_result
        timestamptz created_at
    }

    invoices {
        uuid id PK
        uuid order_id FK "UNIQUE"
        varchar number "UNIQUE (NB-YYYYMM-000001)"
        timestamptz issued_at
        timestamptz created_at
        timestamptz updated_at
    }

    refunds {
        uuid id PK
        uuid order_id FK "UNIQUE (1 refund per order lifecycle)"
        uuid requested_by FK
        bigint amount "CHECK > 0 (Rupiah)"
        text reason
        text decision_reason "Required when REJECTED"
        refund_status_enum status "REQUESTED | APPROVED | REJECTED"
        refund_destination_enum refund_destination "WALLET | ORIGINAL_METHOD"
        uuid decided_by FK "CHECK decided_by <> requested_by"
        timestamptz decided_at
        timestamptz created_at
        timestamptz updated_at
    }

    audit_logs {
        uuid id PK
        uuid actor_id FK "Nullable for system events"
        varchar action
        varchar entity_type
        varchar entity_id
        jsonb before_payload
        jsonb after_payload
        timestamptz created_at
    }
```

---

## 2. Satuan Uang, Model Fee, & Basis Points (`bps`)

Seluruh nilai moneter dan persentase menggunakan **integer murni** (tanpa `float` sama sekali):

| Tabel & Kolom | Mode / Tipe | Satuan | Rentang Valid | Rumus & Makna Bisnis |
| --- | --- | --- | --- | --- |
| `orders.total` | Semua order | Rupiah (`Rp`) | `>= 0` | `subtotal - discount` (tidak memuat fee metode bayar; ADR-004). |
| `payment_method_config.fee_value` | `fee_type = 'NONE'` | Tidak ada | `0` | `fee = 0` |
| `payment_method_config.fee_value` | `fee_type = 'FLAT'` | Rupiah (`Rp`) | `>= 0` | `fee = fee_value` |
| `payment_method_config.fee_value` | `fee_type = 'PERCENT'` | Basis Points (`bps`, `70` = `0,70%`) | `0..10000` | `fee = (principal * fee_value) // 10000` (`floor`). |
| `payment_attempts.amount` | `ORDER` / `TOPUP` | Rupiah (`Rp`) | `> fee` | **Gross payable** = `porsi_pokok + fee`. Order menjadi `PAID` bila `SUM(amount - fee)` dari attempt `PAID` == `orders.total`. |
| `payment_attempts.paid_amount` | `ORDER` / `TOPUP` | Rupiah (`Rp`) | `NULL` atau `>= 0` | Nominal aktual yang benar-benar diterima (mendeteksi kurang/lebih bayar VA pada **BR-14**). |
| `payment_events.amount` | Event gateway | Rupiah (`Rp`) | `NULL` atau `>= 0` | Nominal pada payload webhook/event mentah. |
| `promos.value` | `discount_type = 'FIXED'` | Rupiah (`Rp`) | `> 0` | `discount = min(value, subtotal)` |
| `promos.value` | `discount_type = 'PERCENT'` | Basis Points (`bps`, `1000` = `10,00%`) | `1..10000` | `raw = (subtotal * value) // 10000`; jika `max_discount` tidak null maka `raw = min(raw, max_discount)`; `discount = min(raw, subtotal)`. |
| `wallet_ledger` (`ADJUSTMENT`) | Kredit otomatis | Rupiah (`Rp`) | `<> 0` | Kelebihan bayar (**BR-14**), bayar setelah expire (**BR-15**), dan pengembalian split (**BR-20**) memakai `type = 'ADJUSTMENT'` dan `ref_type = 'PAYMENT_ATTEMPT'`. |

---

## 3. Daftar Constraint & Trigger DB Beserta Bug yang Dicegahnya

| Tabel | Nama Constraint / Trigger | Aturan di Level PostgreSQL | Bug Bisnis yang Dicegah |
| --- | --- | --- | --- |
| `users` | `uq_users_email_lower` | `UNIQUE (lower(email))` | Mencegah akun ganda akibat beda kapitalisasi email (`Budi@mail.com` vs `budi@mail.com`). |
| `users` | `ck_users_failed_login_non_negative` | `failed_login_count >= 0` | Mencegah bug counter negatif yang melumpuhkan lockout 5x login gagal (**BR-08**). |
| `refresh_tokens` | `uq_refresh_tokens_token_hash` | `UNIQUE (token_hash)` | Menjamin pencabutan/rotasi refresh token menargetkan tepat satu sesi tanpa menyimpan token mentah. |
| `wallets` | `uq_wallets_user_id` | `UNIQUE (user_id)` | Mencegah satu user memiliki lebih dari satu wallet (*split balance bug*). |
| `wallets` | `ck_wallets_balance_non_negative` | `balance >= 0` | Pertahanan lapis terakhir **BR-01**: DB menolak transaksi yang membuat saldo negatif. |
| `wallet_ledger` | `ck_wallet_ledger_type_amount_sign` | `TOPUP/REFUND > 0`, `PURCHASE < 0`, `ADJUSTMENT <> 0` | Mencegah *sign-inversion bug* (misal pembelian tercatat positif sehingga menambah saldo). |
| `wallet_ledger` | `trg_wallet_ledger_immutable` | Trigger menolak `UPDATE` dan `DELETE` | Menjaga **BR-09**: mutasi saldo bersifat *append-only* dan tidak bisa dimanipulasi mundur. |
| `products` | `uq_products_sku`, `ck_products_price_positive` | `UNIQUE (sku)`, `price > 0`, `validity_days > 0` | Mencegah duplikasi SKU dan harga nol/negatif yang merusak perhitungan tagihan. |
| `promos` | `uq_promos_code_lower` | `UNIQUE (lower(code))` | Mencegah kode promo kembar beda huruf besar/kecil. |
| `promos` | `ck_promos_percent_bps_range` | `PERCENT` wajib `1..10000` bps | Mencegah salah input diskon > 100%. |
| `promos` | `ck_promos_used_within_quota` | `0 <= used <= quota` | Mencegah *promo over-redemption* saat dua order menjadi `PAID` bersamaan (**BR-03**). |
| `promos` | `ck_promos_valid_window` | `valid_to > valid_from` | Mencegah jadwal promo tidak valid (berakhir sebelum mulai). |
| `orders` | `ck_orders_total_formula` | `total = subtotal - discount` & `0 <= discount <= subtotal` | Menjamin tagihan pokok order murni tanpa kontaminasi fee metode pembayaran (**BR-19**, ADR-004). |
| `orders` | `uq_orders_user_idempotency_key` | `UNIQUE (user_id, idempotency_key)` | Mencegah pembuatan dua order ganda dari retry client yang sama. |
| `order_items` | `ck_order_items_qty_positive` | `qty > 0 AND unit_price > 0` | Mencegah eksploitasi kuantitas negatif pada item belanja. |
| `payment_method_config` | `uq_payment_method_config_method_channel` | `UNIQUE (method_type, channel)` | Mencegah duplikasi konfigurasi channel pembayaran. |
| `payment_method_config` | `ck_pmc_fee_value_by_type` | `NONE=0`, `FLAT>=0`, `PERCENT 0..10000`, `max >= min` | Mencegah fee persentase > 100% atau batas `min_amount > max_amount` (**BR-17**, **BR-19**). |
| `payment_attempts` | `ck_payment_attempts_purpose_order_id` | `(ORDER & order_id NOT NULL) OR (TOPUP & order_id IS NULL)` | Mencegah attempt order tanpa `order_id` atau attempt top-up yang tersambung ke order. |
| `payment_attempts` | `ck_payment_attempts_amount_gt_fee` | `amount > fee`, `fee >= 0`, `paid_amount >= 0` | Menjamin porsi pokok `(amount - fee)` selalu positif (`> 0`) dan nominal bayar aktual tidak negatif. |
| `payment_attempts` | `uq_payment_attempts_user_idempotency_key` | `UNIQUE (user_id, idempotency_key)` | Menegakkan **BR-02**: mencegah pemotongan/pembuatan attempt ganda pada retry pembayaran. |
| `payment_events` | `uq_payment_events_provider_event_id` | `UNIQUE (provider, provider_event_id)` | Menegakkan **BR-11**: satu event provider hanya bisa masuk dan diproses satu kali. |
| `payment_events` | `trg_payment_events_append_only` | Trigger menolak `DELETE` dan mengunci seluruh kolom bukti asli (termasuk `amount`, `raw_payload`, `signature_valid`) | Menjaga bukti forensik webhook (**BR-13**, ADR-003) sambil mengizinkan update `processed_at` & `processing_result`. |
| `invoices` | `uq_invoices_order_id`, `uq_invoices_number` | `UNIQUE (order_id)`, `UNIQUE (number)` | Mencegah satu order punya dua invoice atau nomor faktur `NB-YYYYMM-XXXXXX` kembar. |
| `refunds` | `uq_refunds_order_id` | `UNIQUE (order_id)` | Menegakkan **BR-05** & ADR-004: maksimal 1 refund sepanjang umur order karena `REFUNDED` dan `REFUND_REJECTED` sama-sama bersifat **final** (pengajuan baru setelah `REFUND_REJECTED` ditolak dengan `409 INVALID_STATE_TRANSITION`, dan saat masih `REFUND_REQUESTED` ditolak dengan `409 REFUND_ALREADY_EXISTS`). |
| `refunds` | `ck_refunds_decider_not_requester` | `decided_by IS NULL OR decided_by <> requested_by` | Menegakkan **BR-23**: pengaju refund (termasuk CS yang mengajukan atas nama customer) mustahil meng-approve/reject pengajuannya sendiri. |
| `refunds` | `ck_refunds_decision_consistency` & `ck_refunds_rejection_reason_required` | `REQUESTED` tanpa decider; `APPROVED/REJECTED` wajib decider+waktu; `REJECTED` wajib `decision_reason` | Mencegah status refund yatim tanpa pencatat keputusan atau penolakan refund tanpa alasan. |
| `audit_logs` | `trg_audit_logs_immutable` | Trigger menolak `UPDATE` dan `DELETE` | Menegakkan **BR-10**: seluruh catatan audit bersifat *tamper-proof*. |

---

## 4. Daftar Indeks Database & Query yang Dioptimalkan

Seluruh indeks di luar Primary Key (`id`) yang dibuat di migrasi `0001_initial_schema`:

| Tabel | Nama Indeks / Unique Constraint | Kolom / Ekspresi | Jenis | Query yang Dilayani |
| --- | --- | --- | --- | --- |
| `users` | `uq_users_email_lower` | `lower(email)` | Functional Unique | Lookup login `POST /auth/login` & cek duplikasi registrasi case-insensitive. |
| `users` | `ix_users_role_status` | `(role, status)` | Composite B-Tree | Filter daftar user `GET /admin/users?role=...&status=...` & pencarian customer oleh CS. |
| `refresh_tokens` | `uq_refresh_tokens_token_hash` | `(token_hash)` | Unique B-Tree | Lookup cepat `POST /auth/refresh` & `POST /auth/logout`. |
| `refresh_tokens` | `ix_refresh_tokens_user_id` | `(user_id)` | B-Tree | Revoke massal seluruh sesi milik satu user (misal saat ganti password / suspend). |
| `refresh_tokens` | `ix_refresh_tokens_expires_at` | `(expires_at)` | B-Tree | Pembersihan / inspeksi token kedaluwarsa. |
| `wallets` | `uq_wallets_user_id` | `(user_id)` | Unique B-Tree | Lookup `GET /me/wallet` & penguncian baris `SELECT ... FOR UPDATE` per user. |
| `wallet_ledger` | `ix_wallet_ledger_wallet_created_at` | `(wallet_id, created_at)` | Composite B-Tree | Paginasi mutasi `GET /me/ledger` terurut waktu & rekonsiliasi saldo. |
| `wallet_ledger` | `ix_wallet_ledger_ref` | `(ref_type, ref_id)` | Composite B-Tree | Pelacakan apakah suatu `PAYMENT_ATTEMPT`, `ORDER`, atau `REFUND` sudah menghasilkan baris ledger (invariant check). |
| `products` | `uq_products_sku` | `(sku)` | Unique B-Tree | Lookup SKU saat seed idempoten & validasi admin CRUD produk. |
| `products` | `ix_products_category_active` | `(category, active)` | Composite B-Tree | Katalog publik `GET /products?category=...` (hanya `active = true` untuk Customer/CS). |
| `promos` | `uq_promos_code`, `uq_promos_code_lower` | `(code)`, `lower(code)` | Functional Unique | Lookup `POST /orders/{id}/apply-promo` secara case-insensitive. |
| `orders` | `uq_orders_user_idempotency_key` | `(user_id, idempotency_key)` | Unique B-Tree | Pengecekan idempotency pembuatan order per user. |
| `orders` | `ix_orders_user_status_created_at` | `(user_id, status, created_at)` | Composite B-Tree | Listing `GET /orders` milik seorang Customer dengan filter status & tanggal. |
| `orders` | `ix_orders_status_created_at` | `(status, created_at)` | Composite B-Tree | Listing `GET /orders` lintas seluruh user oleh CS dan Admin dengan filter status & tanggal. |
| `orders` | `ix_orders_status_expires_at` | `(status, expires_at)` | Composite B-Tree | Job kedaluwarsa otomatis (`PENDING_PAYMENT` yang melewati `expires_at`, **BR-04**). |
| `order_items` | `ix_order_items_order_id` | `(order_id)` | B-Tree | Eager loading item saat membuka detail order & invoice. |
| `payment_method_config` | `uq_payment_method_config_method_channel` | `(method_type, channel)` | Unique B-Tree | Lookup aturan limit, fee, dan expiry saat membuat attempt pembayaran (**BR-17**). |
| `payment_attempts` | `uq_payment_attempts_user_idempotency_key` | `(user_id, idempotency_key)` | Unique B-Tree | Lookup idempotency pembayaran (**BR-02**). |
| `payment_attempts` | `ix_payment_attempts_order_status` | `(order_id, status)` | Composite B-Tree | Menghitung `SUM(amount - fee)` attempt `PAID` & membatalkan attempt `PENDING` lama (**BR-16**, **BR-20**). |
| `payment_attempts` | `ix_payment_attempts_user_purpose_paid_at` | `(user_id, purpose, status, paid_at)` | Composite B-Tree | Menghitung akumulasi top-up `PAID` harian per user dalam batas Rp20.000.000 UTC (**BR-18**). |
| `payment_attempts` | `ix_payment_attempts_provider_ref` | `(provider, provider_ref)` | Composite B-Tree | Mencocokkan callback/webhook masuk dengan attempt terkait. |
| `payment_events` | `uq_payment_events_provider_event_id` | `(provider, provider_event_id)` | Unique B-Tree | Deduplikasi event webhook idempotent (**BR-11**). |
| `payment_events` | `ix_payment_events_attempt_id` | `(attempt_id)` | B-Tree | Menampilkan riwayat event gateway untuk suatu attempt pembayaran. |
| `invoices` | `uq_invoices_order_id`, `uq_invoices_number` | `(order_id)`, `(number)` | Unique B-Tree | Lookup `GET /orders/{id}/invoice` & penomoran urut `NB-YYYYMM-XXXXXX`. |
| `refunds` | `uq_refunds_order_id` | `(order_id)` | Unique B-Tree | Cek cepat apakah order sudah pernah memiliki refund (**BR-05**). |
| `refunds` | `ix_refunds_status_created_at` | `(status, created_at)` | Composite B-Tree | Antrean review refund CS/Admin `GET /refunds` berdasarkan status & urutan waktu. |
| `audit_logs` | `ix_audit_logs_actor_created_at` | `(actor_id, created_at)` | Composite B-Tree | Filter `GET /admin/audit-logs` berdasarkan aktor & rentang tanggal. |
| `audit_logs` | `ix_audit_logs_action_created_at` | `(action, created_at)` | Composite B-Tree | Filter `GET /admin/audit-logs` berdasarkan jenis aksi & rentang tanggal. |
| `audit_logs` | `ix_audit_logs_entity` | `(entity_type, entity_id)` | Composite B-Tree | Melacak jejak perubahan sebuah entitas spesifik (misal satu produk/refund/order). |
