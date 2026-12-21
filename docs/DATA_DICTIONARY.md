# Kamus Data & Batas Nilai (DATA_DICTIONARY) — NusaBill (Tahap A)

Dokumen ini mendokumentasikan skema lengkap **14 tabel PostgreSQL 16** NusaBill beserta tipe data, constraint (`PK`, `FK`, `UNIQUE`, `CHECK`), trigger append-only, serta batas nilai (*boundary values*) pada lapisan Pydantic v2 dan Database (`backend/app/models/` & `backend/alembic/versions/0001_initial_schema.py`).

## Konvensi Tipe Global (`ADR-002` & `SPEC.md`)
- **Primary Key:** Seluruh tabel (kecuali `payment_method_config` yang memakai `method` enum sebagai PK) menggunakan `UUID` v4 (`uuid.uuid4()`).
- **Uang (Rupiah):** Seluruh kolom nominal uang bertipe `BIGINT` (`int` integer Rupiah, tanpa sen/pecahan, tidak pernah `FLOAT` atau `NUMERIC` desimal).
- **Persentase / Fee Rate:** Seluruh persentase disimpan dalam **basis points (`bps`)** bertipe `INTEGER`/`BIGINT` (`10000 bps = 100%`, `100 bps = 1%`, `70 bps = 0,70%`).
- **Waktu:** Seluruh kolom timestamp bertipe ` TIMESTAMPTZ` (`TIMESTAMP WITH TIME ZONE`) dalam **UTC**.

---

## 1. Daftar Enum PostgreSQL (`9` Tipe Enum)

| Nama Enum | Nilai Sah |
|---|---|
| `user_role` | `CUSTOMER`, `CS`, `ADMIN` |
| `product_category` | `DATA`, `PULSA`, `VOUCHER` |
| `promo_type` | `PERCENT`, `FIXED` |
| `order_status` | `DRAFT`, `PENDING_PAYMENT`, `PAID`, `PROCESSING`, `COMPLETED`, `CANCELLED`, `EXPIRED`, `REFUND_REQUESTED`, `REFUNDED`, `REFUND_REJECTED` |
| `payment_method` | `WALLET`, `VA_BCA`, `VA_BNI`, `QRIS`, `EWALLET_GOPAY`, `EWALLET_OVO`, `CARD` *(Tahap A aktif: `WALLET`)* |
| `payment_attempt_status` | `INITIATED`, `PENDING`, `PAID`, `FAILED`, `EXPIRED` |
| `ledger_entry_type` | `TOPUP`, `ORDER_PAYMENT`, `REFUND`, `ADJUSTMENT` |
| `refund_status` | `REQUESTED`, `APPROVED`, `REJECTED`, `REFUND_PENDING`, `REFUND_FAILED` *(Tahap A aktif: 3 pertama)* |
| `payment_event_direction` | `INBOUND`, `OUTBOUND` |

---

## 2. Trigger Immutabilitas / Append-Only (`3` Tabel)

Fungsi PL/pgSQL `prevent_append_only_mutation()` dipasang sebagai trigger `BEFORE UPDATE OR DELETE` pada tiga tabel jejak finansial & audit (`ADR-005`):
1. `trg_wallet_ledger_immutable` pada **`wallet_ledger`** — menolak seluruh `UPDATE` dan `DELETE`.
2. `trg_audit_logs_immutable` pada **`audit_logs`** — menolak seluruh `UPDATE` dan `DELETE`.
3. `trg_payment_events_append_only` pada **`payment_events`** — menolak seluruh `UPDATE` dan `DELETE`.

*(Catatan: `POST /test/reset` mengosongkan data menggunakan `TRUNCATE TABLE ... RESTART IDENTITY CASCADE` yang beroperasi pada level tabel, bukan row-level `DELETE`, sehingga trigger tetap utuh dan aktif).*

---

## 3. Spesifikasi Kolom & Constraint `14` Tabel

### 3.1 `users` (Akun Pengguna)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai (DB & Pydantic) |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK` |
| `email` | `VARCHAR(255)` | NOT NULL | — | `UNIQUE` (`uq_users_email`), dinormalisasi `strip().lower()`, format email valid |
| `password_hash` | `VARCHAR(255)` | NOT NULL | — | Hash `bcrypt`; input plaintext Pydantic: `8..128` karakter |
| `full_name` | `VARCHAR(120)` | NOT NULL | — | Input Pydantic: setelah `strip()` panjang `1..120` karakter |
| `role` | `user_role` | NOT NULL | `'CUSTOMER'` | `CUSTOMER`, `CS`, atau `ADMIN` |
| `active` | `BOOLEAN` | NOT NULL | `true` | `false` memblokir login/refresh/akses API (`403 ACCOUNT_INACTIVE`) |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | — |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | — |

### 3.2 `refresh_tokens` (Sesi Refresh Token & Rotasi)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK` |
| `user_id` | `UUID` | NOT NULL | — | `FK -> users.id (ON DELETE CASCADE)`, indexed |
| `token_hash` | `VARCHAR(64)` | NOT NULL | — | `UNIQUE` (`uq_refresh_tokens_token_hash`), SHA-256 hex digest dari JWT refresh |
| `expires_at` | `TIMESTAMPTZ` | NOT NULL | — | `issued_at + 7 hari` |
| `revoked_at` | `TIMESTAMPTZ` | NULL | `NULL` | Terisi timestamp UTC saat logout, rotasi `/auth/refresh`, ganti password, atau user dinonaktifkan |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | — |

### 3.3 `wallets` (Dompet Pelanggan — 1:1 dengan `CUSTOMER`)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK` |
| `user_id` | `UUID` | NOT NULL | — | `FK -> users.id (ON DELETE RESTRICT)`, `UNIQUE` (`uq_wallets_user_id`) |
| `balance` | `BIGINT` | NOT NULL | `0` | `CHECK ck_wallets_balance_non_negative (balance >= 0)` *(Catatan: saat `BUG_DOUBLE_SPEND_WITHOUT_LOCK` tidak mematikan `CHECK` DB, saldo negatif ditolak DB; invarian wajib `balance == COALESCE(SUM(wallet_ledger.amount), 0)`)* |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | Dikunci dengan `SELECT ... FOR UPDATE` pada setiap mutasi normal |

### 3.4 `wallet_ledger` (Buku Besar Mutasi Saldo — Append-Only)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK`; dilindungi `trg_wallet_ledger_immutable` |
| `wallet_id` | `UUID` | NOT NULL | — | `FK -> wallets.id (ON DELETE RESTRICT)`, indexed |
| `entry_type` | `ledger_entry_type` | NOT NULL | — | `TOPUP` (`+`), `ORDER_PAYMENT` (`-`), `REFUND` (`+`), `ADJUSTMENT` (`+/-`) |
| `amount` | `BIGINT` | NOT NULL | — | `CHECK ck_wallet_ledger_amount_non_zero (amount <> 0)` & `CHECK ck_wallet_ledger_entry_sign`: `TOPUP`/`REFUND` wajib `> 0`, `ORDER_PAYMENT` wajib `< 0` |
| `balance_after` | `BIGINT` | NOT NULL | — | `CHECK ck_wallet_ledger_balance_after_non_negative (balance_after >= 0)` |
| `reference_type` | `VARCHAR(50)` | NOT NULL | — | Mis. `'TOPUP'`, `'ORDER'`, `'REFUND'` |
| `reference_id` | `UUID` | NULL | `NULL` | ID order/refund terkait |
| `idempotency_key` | `VARCHAR(128)` | NULL | `NULL` | `UNIQUE (wallet_id, idempotency_key)` (`uq_wallet_ledger_wallet_idempotency`); input topup `1..128` karakter |
| `description` | `VARCHAR(255)` | NULL | `NULL` | Ringkasan mutasi |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | — |
- **Batas Bisnis Top-Up (`POST /wallet/topup`):** Minimal `10_000` (`Rp 10.000`), maksimal `10_000_000` (`Rp 10.000.000`) per transaksi; batas akumulasi harian per user `20_000_000` (`Rp 20.000.000` per hari kalender UTC).

### 3.5 `products` (Katalog Produk Digital)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK` |
| `sku` | `VARCHAR(64)` | NOT NULL | — | `UNIQUE` (`uq_products_sku`); Pydantic: `1..64` karakter (`^[A-Z0-9][A-Z0-9_-]*$`, dinormalisasi uppercase) |
| `name` | `VARCHAR(160)` | NOT NULL | — | Pydantic: `1..160` karakter setelah `strip()` |
| `category` | `product_category` | NOT NULL | — | `DATA`, `PULSA`, atau `VOUCHER` |
| `price` | `BIGINT` | NOT NULL | — | `CHECK ck_products_price_positive (price > 0)`; Pydantic: `1..1_000_000_000` |
| `validity_days` | `INTEGER` | NOT NULL | — | `CHECK ck_products_validity_days_positive (validity_days > 0)`; Pydantic: `1..3650` |
| `description` | `TEXT` | NULL | `NULL` | Opsional (`<= 1000` karakter di Pydantic) |
| `active` | `BOOLEAN` | NOT NULL | `true` | Soft-delete mengubah `active = false` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | — |

### 3.6 `promos` (Kode Promo & Aturan Diskon)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK` |
| `code` | `VARCHAR(50)` | NOT NULL | — | `UNIQUE` (`uq_promos_code`); dinormalisasi `strip().upper()`, panjang `2..50` |
| `promo_type` | `promo_type` | NOT NULL | — | `PERCENT` (dalam `bps`) atau `FIXED` (dalam Rupiah) |
| `value` | `BIGINT` | NOT NULL | — | `CHECK ck_promos_value_positive (value > 0)` & `CHECK ck_promos_percent_max_bps (promo_type <> 'PERCENT' OR value <= 10000)` (`1..10000` bps untuk `PERCENT`) |
| `min_subtotal` | `BIGINT` | NOT NULL | `0` | `CHECK ck_promos_min_subtotal_non_negative (min_subtotal >= 0)` |
| `max_discount` | `BIGINT` | NULL | `NULL` | `CHECK ck_promos_max_discount_positive (max_discount IS NULL OR max_discount > 0)` |
| `max_uses` | `INTEGER` | NULL | `NULL` | `CHECK ck_promos_max_uses_positive (max_uses IS NULL OR max_uses > 0)` (`NULL` = kuota tak terbatas) |
| `used_count` | `INTEGER` | NOT NULL | `0` | `CHECK ck_promos_used_count_bounds (used_count >= 0 AND (max_uses IS NULL OR used_count <= max_uses))` |
| `valid_from` | `TIMESTAMPTZ` | NOT NULL | — | Batas bawah inklusif (`now >= valid_from`) |
| `valid_until` | `TIMESTAMPTZ` | NOT NULL | — | `CHECK ck_promos_valid_window (valid_until > valid_from)`; batas atas inklusif (`now <= valid_until`) |
| `active` | `BOOLEAN` | NOT NULL | `true` | Soft-delete mengubah `active = false` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | — |

### 3.7 `orders` (Header Pesanan)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK` |
| `customer_id` | `UUID` | NOT NULL | — | `FK -> users.id (ON DELETE RESTRICT)`, indexed |
| `created_by` | `UUID` | NOT NULL | — | `FK -> users.id (ON DELETE RESTRICT)` (sama dengan `customer_id` bila dibuat sendiri; UUID `CS`/`ADMIN` bila dibuatkan staf) |
| `promo_id` | `UUID` | NULL | `NULL` | `FK -> promos.id (ON DELETE RESTRICT)` |
| `promo_code` | `VARCHAR(50)` | NULL | `NULL` | Snapshot kode promo saat dipasang |
| `status` | `order_status` | NOT NULL | `'DRAFT'` | Indexed; mengikuti `STATE_TRANSITIONS.md` |
| `subtotal` | `BIGINT` | NOT NULL | — | `CHECK ck_orders_amounts (subtotal >= 0 AND discount >= 0 AND discount <= subtotal AND total = subtotal - discount)` |
| `discount` | `BIGINT` | NOT NULL | `0` | Lihat `ck_orders_amounts` |
| `total` | `BIGINT` | NOT NULL | — | `subtotal - discount` (`>= 0`) |
| `idempotency_key` | `VARCHAR(128)` | NULL | `NULL` | `UNIQUE (customer_id, idempotency_key)` (`uq_orders_customer_idempotency`); opsional `1..128` karakter |
| `notes` | `VARCHAR(500)` | NULL | `NULL` | Opsional (`<= 500` karakter) |
| `submitted_at` | `TIMESTAMPTZ` | NULL | `NULL` | Diisi saat `DRAFT -> PENDING_PAYMENT` |
| `expires_at` | `TIMESTAMPTZ` | NULL | `NULL` | `submitted_at + 30 menit` (`BR-08`) |
| `paid_at` | `TIMESTAMPTZ` | NULL | `NULL` | Diisi saat `PENDING_PAYMENT -> PAID` (acuan jendela refund 7 hari) |
| `cancelled_at` | `TIMESTAMPTZ` | NULL | `NULL` | Diisi saat `-> CANCELLED` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | — |

### 3.8 `order_items` (Rincian Item & Snapshot Harga Pesanan)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK` |
| `order_id` | `UUID` | NOT NULL | — | `FK -> orders.id (ON DELETE CASCADE)`, indexed |
| `product_id` | `UUID` | NOT NULL | — | `FK -> products.id (ON DELETE RESTRICT)` |
| `product_sku` | `VARCHAR(64)` | NOT NULL | — | Snapshot SKU produk saat `POST /orders` |
| `product_name` | `VARCHAR(160)` | NOT NULL | — | Snapshot nama produk saat `POST /orders` |
| `unit_price` | `BIGINT` | NOT NULL | — | `CHECK ck_order_items_Amounts (unit_price > 0 AND quantity >= 1 AND quantity <= 10 AND line_subtotal = unit_price * quantity)` |
| `quantity` | `INTEGER` | NOT NULL | — | **`1..10` per item**; jumlah baris item per order di Pydantic: **`1..20` item** (`product_id` duplikat dalam satu payload ditolak `422` atau wajib unik per baris: di `OrderCreateRequest`, daftar `items` menerima `1..20` elemen masing-masing `quantity 1..10`) |
| `line_subtotal` | `BIGINT` | NOT NULL | — | `unit_price * quantity` |

### 3.9 `payment_method_config` (Konfigurasi Metode Pembayaran — Siap Tahap C)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `method` | `payment_method` | NOT NULL | — | `PK` (`WALLET`, `VA_BCA`, `VA_BNI`, `QRIS`, `EWALLET_GOPAY`, `EWALLET_OVO`, `CARD`) |
| `enabled` | `BOOLEAN` | NOT NULL | `true` | Status aktif metode |
| `fee_fixed` | `BIGINT` | NOT NULL | `0` | `CHECK (fee_fixed >= 0)` |
| `fee_rate_bps` | `INTEGER` | NOT NULL | `0` | `CHECK (fee_rate_bps >= 0 AND fee_rate_bps <= 10000)` |
| `min_amount` | `BIGINT` | NOT NULL | `0` | `CHECK (min_amount >= 0)` |
| `max_amount` | `BIGINT` | NOT NULL | `100000000` | `CHECK (max_amount >= min_amount)` |
| `expiry_seconds` | `INTEGER` | NOT NULL | `1800` | `CHECK (expiry_seconds > 0)` |
| `maintenance_start` / `maintenance_end` | `TIMESTAMPTZ` | NULL | `NULL` | Jendela pemeliharaan metode (Tahap C) |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | — |

### 3.10 `payment_attempts` (Percobaan Pembayaran Order)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK` |
| `order_id` | `UUID` | NOT NULL | — | `FK -> orders.id (ON DELETE RESTRICT)`, indexed |
| `method` | `payment_method` | NOT NULL | — | Di Tahap A selalu `'WALLET'` |
| `status` | `payment_attempt_status` | NOT NULL | `'INITIATED'` | `INITIATED`, `PENDING`, `PAID`, `FAILED`, `EXPIRED` |
| `amount` | `BIGINT` | NOT NULL | — | `CHECK ck_payment_attempts_amounts (amount >= 0 AND fee >= 0 AND paid_amount = amount + fee)` |
| `fee` | `BIGINT` | NOT NULL | `0` | Di Tahap A (`WALLET`) selalu `0` |
| `paid_amount` | `BIGINT` | NOT NULL | — | `amount + fee` |
| `idempotency_key` | `VARCHAR(128)` | NOT NULL | — | `UNIQUE` (`uq_payment_attempts_idempotency_key`); **header wajib** `1..128` karakter pada `POST /orders/{id}/pay` |
| `provider_reference` | `VARCHAR(128)` | NULL | `NULL` | `UNIQUE` (`uq_payment_attempts_provider_reference`, mis. `FGW-...`) |
| `payment_instructions` | `JSONB` | NULL | `NULL` | Payload instruksi VA/QRIS/redirect (Tahap C) |
| `failure_code` | `VARCHAR(64)` | NULL | `NULL` | Diisi saat `FAILED` (mis. `'GATEWAY_DECLINED'`) |
| `expires_at` / `paid_at` | `TIMESTAMPTZ` | NULL | `NULL` | Timestamp batas bayar / lunas |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | — |

### 3.11 `payment_events` (Log Event Gateway & Webhook — Append-Only)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK`; dilindungi `trg_payment_events_append_only` |
| `payment_attempt_id` | `UUID` | NULL | `NULL` | `FK -> payment_attempts.id (ON DELETE RESTRICT)`, indexed |
| `event_id` | `VARCHAR(128)` | NOT NULL | — | `UNIQUE` (`uq_payment_events_event_id`) untuk deduplikasi webhook |
| `direction` | `payment_event_direction` | NOT NULL | — | `OUTBOUND` (request ke gateway) atau `INBOUND` (webhook masuk) |
| `event_type` | `VARCHAR(64)` | NOT NULL | — | Mis. `'CHARGE_REQUEST'`, `'WEBHOOK_CALLBACK'` |
| `signature_valid` | `BOOLEAN` | NULL | `NULL` | Hasil verifikasi HMAC pada event `INBOUND` |
| `payload` | `JSONB` | NOT NULL | — | Payload mentah/terstruktur event |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | — |

### 3.12 `invoices` (Faktur Resmi Order Lunas)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK` |
| `order_id` | `UUID` | NOT NULL | — | `FK -> orders.id (ON DELETE RESTRICT)`, `UNIQUE` (`uq_invoices_order_id`, maksimal 1 invoice per order) |
| `invoice_number` | `VARCHAR(32)` | NOT NULL | — | `UNIQUE` (`uq_invoices_invoice_number`), pola `INV-YYYYMMDD-NNNNNN` berbasis sequence DB `invoice_number_seq` |
| `subtotal` / `discount` / `fee` / `total` | `BIGINT` | NOT NULL | — | `CHECK (subtotal >= 0 AND discount >= 0 AND fee >= 0 AND total = subtotal - discount + fee)` |
| `issued_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | Waktu penerbitan saat order mencapai `PAID` |

### 3.13 `refunds` (Pengajuan & Keputusan Pengembalian Dana)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK` |
| `order_id` | `UUID` | NOT NULL | — | `FK -> orders.id (ON DELETE RESTRICT)`, `UNIQUE` (`uq_refunds_order_id` — maksimal 1 pengajuan refund per order) |
| `requested_by` | `UUID` | NOT NULL | — | `FK -> users.id (ON DELETE RESTRICT)` |
| `decided_by` | `UUID` | NULL | `NULL` | `FK -> users.id (ON DELETE RESTRICT)`; pada aplikasi wajib `decided_by != requested_by` (`BR-23`) |
| `status` | `refund_status` | NOT NULL | `'REQUESTED'` | `REQUESTED`, `APPROVED`, `REJECTED` |
| `amount` | `BIGINT` | NOT NULL | — | `CHECK ck_refunds_amount_positive (amount > 0)`; selalu sama dengan `orders.total` (full refund `BR-19`) |
| `reason` | `VARCHAR(500)` | NOT NULL | — | Alasan pengajuan/penolakan (`1..500` karakter setelah `strip()`) |
| `requested_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | Waktu pengajuan |
| `decided_at` | `TIMESTAMPTZ` | NULL | `NULL` | Waktu approve/reject |

### 3.14 `audit_logs` (Jejak Audit Aksi Sensitif — Append-Only)
| Kolom | Tipe SQL | Null? | Default | Constraint & Batas Nilai |
|---|---|---|---|---|
| `id` | `UUID` | NOT NULL | `uuid4` | `PK`; dilindungi `trg_audit_logs_immutable` |
| `actor_id` | `UUID` | NULL | `NULL` | `FK -> users.id (ON DELETE SET NULL)` (`NULL` untuk aksi `SYSTEM` seperti webhook atau job expiry) |
| `actor_role` | `VARCHAR(20)` | NOT NULL | — | `'CUSTOMER'`, `'CS'`, `'ADMIN'`, `'SYSTEM'`, atau `'ANONYMOUS'` |
| `action` | `VARCHAR(80)` | NOT NULL | — | Indexed; mis. `AUTH_LOGIN`, `WALLET_TOPUP`, `ORDER_CREATED`, `ORDER_PAID`, `REFUND_APPROVED`, `USER_UPDATED`, `PROMO_CREATED`, dll. |
| `entity_type` | `VARCHAR(50)` | NOT NULL | — | Mis. `'USER'`, `'WALLET'`, `'PRODUCT'`, `'PROMO'`, `'ORDER'`, `'REFUND'` |
| `entity_id` | `VARCHAR(64)` | NULL | `NULL` | UUID entitas sasaran dalam string |
| `metadata` | `JSONB` | NOT NULL | `'{}'` | Detail perubahan sebelum/sesudah (tanpa secret/password) |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | UTC now | Indexed |

---

## 4. Ringkasan Batas Nilai (*Boundary Reference*) Lintas Modul

| Parameter | Nilai Minimum Sah | Nilai Maksimum Sah | Perilaku di Luar Batas |
|---|---|---|---|
| Panjang password (`register` / `change-password`) | `8` karakter | `128` karakter | `422 VALIDATION_ERROR` |
| Panjang `full_name` (setelah `strip()`) | `1` karakter | `120` karakter | `422 VALIDATION_ERROR` |
| Nominal top-up per transaksi (`POST /wallet/topup`) | `10_000` (`Rp 10.000`) | `10_000_000` (`Rp 10.000.000`) | `422 TOPUP_LIMIT_EXCEEDED` |
| Akumulasi top-up harian per user (hari UTC) | — | `20_000_000` (`Rp 20.000.000`) | `422 TOPUP_LIMIT_EXCEEDED` |
| Jumlah baris `items` pada `POST /orders` | `1` baris | `20` baris | `422 VALIDATION_ERROR` |
| Kuantitas per item (`items[i].quantity`) | `1` unit | `10` unit | `422 VALIDATION_ERROR` |
| Panjang header `Idempotency-Key` | `1` karakter | `128` karakter | `422 VALIDATION_ERROR` |
| Nilai promo `PERCENT` (`bps`) | `1` bps (`0,01%`) | `10_000` bps (`100%`) | `422 VALIDATION_ERROR` |
| Jendela waktu pembayaran order (`expires_at - submitted_at`) | — | Tepat `30 menit` (`< expires_at` masih valid; `>= expires_at` kedaluwarsa) | `409 ORDER_EXPIRED` |
| Jendela waktu pengajuan refund (`now - paid_at`) | `0` detik | `7 hari` **inklusif** (`604.800` detik; `<= 7 hari` valid, `> 7 hari` ditolak) | `409 REFUND_WINDOW_EXPIRED` |
| Plafon nominal approve refund oleh `CS` | `1` (`Rp 1`) | `500_000` (`Rp 500.000`) **inklusif** (`> 500_000` butuh `ADMIN`) | `403 REFUND_LIMIT_EXCEEDED` |
| Pagination `page` / `page_size` | `page >= 1`, `page_size >= 1` | `page_size <= 100` (default `20` atau `50` tergantung endpoint) | `422 VALIDATION_ERROR` |
