# Kamus Data & Batas Nilai (`docs/DATA_DICTIONARY.md`)

Dokumen ini merinci seluruh **`14` tabel PostgreSQL 16** NusaBill beserta kolom, tipe data, constraint (`PK`, `FK`, `UNIQUE`, `CHECK`), trigger append-only, serta batas nilai (*boundary values*) pada lapisan Pydantic v2 dan Database berdasarkan [`docs/ERD.md`](./ERD.md), [`docs/SPEC.md`](./SPEC.md), dan `backend/alembic/versions/0001_initial_schema.py`.

## Konvensi Tipe Global (`SPEC.md` §1 & `ADR-002`)
- **ID:** Seluruh Primary Key memakai `UUID` v4 (`uuid.uuid4()`).
- **Uang (Rupiah):** Seluruh nominal uang bertipe `BIGINT` integer Rupiah murni (tanpa `float` atau desimal).
- **Persentase (Diskon & Fee):** Integer **basis points (`bps`)** (`10000 = 100,00%`, `1000 = 10,00%`, `70 = 0,70%`), pembulatan selalu ke bawah (`floor`).
- **Waktu:** Seluruh timestamp bertipe `TIMESTAMPTZ` dalam **UTC** (ISO 8601).

---

## 1. Trigger Imutabilitas / Append-Only (`3` Tabel)

1. **`trg_wallet_ledger_immutable` (`wallet_ledger`):** Menolak seluruh `UPDATE` dan `DELETE` (`ERRCODE 55000`, `BR-09`).
2. **`trg_audit_logs_immutable` (`audit_logs`):** Menolak seluruh `UPDATE` dan `DELETE` (`ERRCODE 55000`, `BR-10`).
3. **`trg_payment_events_append_only` (`payment_events`):** Menolak seluruh `DELETE` dan mengunci semua kolom bukti asli (`amount`, `raw_payload`, `signature_valid`, `provider_event_id`, dll.), namun mengizinkan `UPDATE` hanya pada `processed_at` dan `processing_result` (`ADR-003`, `IMP-12`).

---

## 2. Spesifikasi `14` Tabel & Kolom

### 2.1 `users`
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK` |
| `email` | `VARCHAR` | NOT NULL | `UNIQUE (lower(email))` (`uq_users_email_lower`); dinormalisasi `strip().lower()` |
| `password_hash` | `VARCHAR` | NOT NULL | Hash Argon2id; input password Pydantic: `8..128` karakter, **wajib minimal 1 huruf dan 1 angka** (`IMP-01`) |
| `full_name` | `VARCHAR` | NOT NULL | Nama lengkap non-kosong setelah `strip()` (`1..120` karakter) |
| `role` | `user_role_enum` | NOT NULL | `'CUSTOMER'`, `'CS'`, `'ADMIN'` |
| `status` | `user_status_enum` | NOT NULL | `'ACTIVE'`, `'SUSPENDED'` |
| `failed_login_count` | `INTEGER` | NOT NULL | Default `0`; `CHECK ck_users_failed_login_non_negative (failed_login_count >= 0)` |
| `locked_until` | `TIMESTAMPTZ` | NULL | Diisi `clock.now() + 15 menit` saat `failed_login_count` mencapai `5` (`BR-08`) |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC timestamp |

### 2.2 `refresh_tokens`
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK` |
| `user_id` | `UUID` | NOT NULL | `FK -> users.id`, indexed (`ix_refresh_tokens_user_id`) |
| `token_hash` | `VARCHAR` | NOT NULL | `UNIQUE` (`uq_refresh_tokens_token_hash`), SHA-256 hash dari refresh token mentah |
| `expires_at` | `TIMESTAMPTZ` | NOT NULL | `issued_at + 7 hari` (`SPEC.md` §1) |
| `revoked_at` | `TIMESTAMPTZ` | NULL | Diisi saat rotasi `/auth/refresh`, `/auth/logout`, ganti password, atau user di-`SUSPENDED` |
| `replaced_by_id` | `UUID` | NULL | `FK -> refresh_tokens.id`; bila dikirim ulang saat tidak null -> deteksi replay mencabut semua sesi user (`IMP-03`) |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | UTC timestamp |

### 2.3 `wallets`
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK` |
| `user_id` | `UUID` | NOT NULL | `FK -> users.id`, `UNIQUE` (`uq_wallets_user_id`); hanya dimiliki akun `CUSTOMER` |
| `balance` | `BIGINT` | NOT NULL | Default `0`; `CHECK ck_wallets_balance_non_negative (balance >= 0)`; invarian wajib `balance == COALESCE(SUM(wallet_ledger.amount), 0)` (`BR-01`, `BR-09`) |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | Dikunci `SELECT ... FOR UPDATE` pada mutasi saldo |

### 2.4 `wallet_ledger` *(Append-Only)*
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK`; dilindungi `trg_wallet_ledger_immutable` |
| `wallet_id` | `UUID` | NOT NULL | `FK -> wallets.id`, indexed `(wallet_id, created_at)` |
| `type` | `ledger_type_enum` | NOT NULL | `'TOPUP'`, `'PURCHASE'`, `'REFUND'`, `'ADJUSTMENT'` |
| `amount` | `BIGINT` | NOT NULL | `CHECK ck_wallet_ledger_type_amount_sign`: `TOPUP`/`REFUND` `> 0`, `PURCHASE` `< 0`, `ADJUSTMENT` `<> 0` |
| `ref_type` | `ledger_ref_type_enum` | NOT NULL | `'PAYMENT_ATTEMPT'`, `'ORDER'`, `'REFUND'` |
| `ref_id` | `UUID` | NOT NULL / NULL | UUID referensi transaksi sumber; indexed `(ref_type, ref_id)` |
| `description` | `VARCHAR` | NULL | Keterangan mutasi |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | UTC timestamp |

### 2.5 `products`
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK` |
| `sku` | `VARCHAR` | NOT NULL | `UNIQUE` (`uq_products_sku`), pola `^[A-Z0-9_-]{2,64}$` (dinormalisasi uppercase) |
| `name` | `VARCHAR` | NOT NULL | Nama produk non-kosong |
| `description` | `TEXT` | NULL | Deskripsi opsional |
| `category` | `product_category_enum` | NOT NULL | `'DATA'`, `'PULSA'`, `'VOUCHER'`; indexed `(category, active)` |
| `price` | `BIGINT` | NOT NULL | `CHECK ck_products_price_positive (price > 0)` (integer Rupiah) |
| `validity_days` | `INTEGER` | NOT NULL | `CHECK (validity_days > 0)` |
| `active` | `BOOLEAN` | NOT NULL | Default `true`; `DELETE /admin/products/{id}` mengubah `active = false` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC timestamp |

### 2.6 `promos`
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK` |
| `code` | `VARCHAR` | NOT NULL | `UNIQUE (lower(code))` (`uq_promos_code_lower`), pola `2..64` karakter `[A-Z0-9_-]` uppercase |
| `discount_type` | `discount_type_enum` | NOT NULL | `'PERCENT'` (dalam `bps`) atau `'FIXED'` (dalam Rupiah) |
| `value` | `BIGINT` | NOT NULL | `CHECK ck_promos_percent_bps_range`: `PERCENT` wajib `1..10000` bps; `FIXED` wajib `> 0` Rupiah |
| `max_discount` | `BIGINT` | NULL | `CHECK (max_discount IS NULL OR max_discount > 0)`; pada `FIXED` wajib `NULL` (`422` bila diisi) |
| `min_spend` | `BIGINT` | NOT NULL | Default `0`; `CHECK (min_spend >= 0)` |
| `quota` | `INTEGER` | NOT NULL | `CHECK (quota >= 0)` |
| `used` | `INTEGER` | NOT NULL | Default `0`; `CHECK ck_promos_used_within_quota (0 <= used AND used <= quota)` |
| `valid_from` / `valid_to` | `TIMESTAMPTZ` | NOT NULL | `CHECK ck_promos_valid_window (valid_to > valid_from)`; evaluasi inklusif `valid_from <= now <= valid_to` |
| `active` | `BOOLEAN` | NOT NULL | Default `true`; soft-delete mengubah `active = false` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC timestamp |

### 2.7 `orders`
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK` |
| `user_id` | `UUID` | NOT NULL | `FK -> users.id` (pelanggan pemilik order) |
| `created_by` | `UUID` | NOT NULL | `FK -> users.id` (sama dengan `user_id` bila dibuat mandiri; ID `CS`/`ADMIN` bila dibuat atas nama pelanggan) |
| `status` | `order_status_enum` | NOT NULL | `DRAFT`, `PENDING_PAYMENT`, `PAID`, `PROCESSING`, `COMPLETED`, `CANCELLED`, `EXPIRED`, `REFUND_REQUESTED`, `REFUNDED`, `REFUND_REJECTED` |
| `subtotal` / `discount` / `total` | `BIGINT` | NOT NULL | `CHECK ck_orders_total_formula (subtotal >= 0 AND 0 <= discount AND discount <= subtotal AND total = subtotal - discount)` |
| `promo_id` | `UUID` | NULL | `FK -> promos.id` |
| `expires_at` | `TIMESTAMPTZ` | NULL | `clock.now() + 15 menit` (`900` detik) saat masuk `PENDING_PAYMENT` (`BR-04`) |
| `paid_at` | `TIMESTAMPTZ` | NULL | Waktu pelunasan UTC (acuan jendela refund `<= 7 hari`) |
| `idempotency_key` | `VARCHAR(128)` | NULL | `UNIQUE (user_id, idempotency_key)` (`uq_orders_user_idempotency_key`) |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC timestamp |

### 2.8 `order_items`
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK` |
| `order_id` | `UUID` | NOT NULL | `FK -> orders.id`, indexed |
| `product_id` | `UUID` | NOT NULL | `FK -> products.id` (item ber-`product_id` sama pada request `POST /orders` digabung kuantitasnya `IMP-06`) |
| `qty` | `INTEGER` | NOT NULL | `CHECK ck_order_items_qty_positive (qty > 0)` |
| `unit_price` | `BIGINT` | NOT NULL | `CHECK (unit_price > 0)`; selalu diambil dari `products.price` server-side saat pembuatan order (`IMP-06`) |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC timestamp |

### 2.9 `payment_method_config`
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK` |
| `method_type` / `channel` | `ENUM` / `VARCHAR` | NOT NULL | `UNIQUE (method_type, channel)` (`INSTAN/WALLET`, `VA`, `QRIS`, `REDIRECT`, `KARTU`, `GERAI`, `MANUAL`) |
| `active` | `BOOLEAN` | NOT NULL | Status aktif metode |
| `min_amount` / `max_amount` | `BIGINT` | NOT NULL | `CHECK (min_amount >= 0 AND max_amount >= min_amount)` |
| `expires_in_seconds` | `INTEGER` | NOT NULL | `CHECK (expires_in_seconds > 0)` |
| `fee_type` / `fee_value` | `ENUM` / `BIGINT` | NOT NULL | `CHECK ck_pmc_fee_value_by_type`: `NONE=0`, `FLAT>=0`, `PERCENT 0..10000` bps |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC timestamp |

### 2.10 `payment_attempts`
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK` |
| `purpose` | `payment_purpose_enum` | NOT NULL | `'ORDER'` atau `'TOPUP'` |
| `order_id` | `UUID` | NULL | `FK -> orders.id`; `CHECK ck_payment_attempts_purpose_order_id`: wajib isi saat `ORDER`, wajib `NULL` saat `TOPUP` |
| `user_id` | `UUID` | NOT NULL | `FK -> users.id` |
| `method_type` / `channel` / `provider` | `ENUM`/`VARCHAR` | NOT NULL | Provider: `'FAKE'`, `'MIDTRANS'`, `'XENDIT'` |
| `provider_ref` | `VARCHAR` | NULL | Referensi eksternal/simulator gateway |
| `amount` / `fee` / `paid_amount` | `BIGINT` | NOT NULL/NULL | `CHECK ck_payment_attempts_amount_gt_fee (fee >= 0 AND amount > fee AND (paid_amount IS NULL OR paid_amount >= 0))` |
| `status` | `payment_attempt_status_enum` | NOT NULL | `PENDING`, `AUTHORIZED`, `PAID`, `FAILED`, `EXPIRED`, `CANCELLED`, `REFUNDED` |
| `expires_at` / `paid_at` | `TIMESTAMPTZ` | NULL | Timestamp batas & waktu bayar |
| `idempotency_key` | `VARCHAR(128)` | NULL | `UNIQUE (user_id, idempotency_key)` (`uq_payment_attempts_user_idempotency_key`) |
| `request_payload` / `response_payload` | `JSONB` | NULL | Fingerprint payload kanonis (`BR-02`) & respons |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC timestamp |

### 2.11 `payment_events` *(Append-Only Forensik)*
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK`; dilindungi `trg_payment_events_append_only` (`IMP-12`) |
| `attempt_id` | `UUID` | NULL | `FK -> payment_attempts.id` (nullable untuk event tak dikenal) |
| `provider` / `provider_event_id` | `ENUM`/`VARCHAR` | NOT NULL | `UNIQUE (provider, provider_event_id)` (`uq_payment_events_provider_event_id`, `BR-11`) |
| `event_type` | `VARCHAR` | NOT NULL | Mis. `payment.paid`, `payment.failed`, `payment.timeout`, `payment.pending`, `payment.callback` |
| `amount` | `BIGINT` | NULL | `CHECK (amount IS NULL OR amount >= 0)` |
| `raw_payload` | `JSONB` | NOT NULL | Payload mentah yang diterima |
| `signature_valid` | `BOOLEAN` | NOT NULL | `false` saat HMAC gagal (`BR-13`) |
| `received_at` / `processed_at` | `TIMESTAMPTZ` | NOT NULL/NULL | Waktu terima & selesai olah |
| `processing_result` | `VARCHAR` | NULL | Mis. `PROCESSED_PAID`, `REJECTED_INVALID_SIGNATURE`, `IGNORED_TERMINAL_PAID`, `ORDER_NOT_PAYABLE_EXPIRED` |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | UTC timestamp |

### 2.12 `invoices`
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK` |
| `order_id` | `UUID` | NOT NULL | `FK -> orders.id`, `UNIQUE` (`uq_invoices_order_id`) |
| `number` | `VARCHAR` | NOT NULL | `UNIQUE` (`uq_invoices_number`), pola **`NB-YYYYMM-XXXXXX`** (dikunci dengan `pg_advisory_xact_lock` per bulan UTC) |
| `issued_at` / `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL | UTC timestamp saat order mencapai `PAID` |

### 2.13 `refunds`
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK` |
| `order_id` | `UUID` | NOT NULL | `FK -> orders.id`, `UNIQUE` (`uq_refunds_order_id` — maks 1 refund per order, `BR-05`) |
| `requested_by` | `UUID` | NOT NULL | `FK -> users.id` |
| `amount` | `BIGINT` | NOT NULL | `CHECK (amount > 0)`; selalu `orders.total` (`subtotal - discount`) |
| `reason` | `TEXT` | NOT NULL | Alasan pengajuan (`1..1000` karakter non-spasi) |
| `decision_reason` | `TEXT` | NULL | `CHECK ck_refunds_rejection_reason_required`: wajib non-kosong saat `status = 'REJECTED'` (`1..1000` karakter) |
| `status` | `refund_status_enum` | NOT NULL | `'REQUESTED'`, `'APPROVED'`, `'REJECTED'` |
| `refund_destination` | `refund_destination_enum` | NOT NULL | `'WALLET'`, `'ORIGINAL_METHOD'` *(Tahap A selalu `'WALLET'`)* |
| `decided_by` | `UUID` | NULL | `FK -> users.id`; `CHECK ck_refunds_decider_not_requester (decided_by IS NULL OR decided_by <> requested_by)` (`BR-23`) |
| `decided_at` / `created_at` / `updated_at` | `TIMESTAMPTZ` | NULL/NOT NULL | Konsistensi dijaga `ck_refunds_decision_consistency` |

### 2.14 `audit_logs` *(Append-Only)*
| Kolom | Tipe SQL | Null? | Constraint & Nilai Valid / Batas |
|---|---|---|---|
| `id` | `UUID` | NOT NULL | `PK`; dilindungi `trg_audit_logs_immutable` (`BR-10`) |
| `actor_id` | `UUID` | NULL | `FK -> users.id` (`NULL` untuk event sistem seperti late callback) |
| `action` | `VARCHAR` | NOT NULL | Mis. `ADMIN_LOGIN`, `PRODUCT_CREATE/UPDATE/DELETE`, `PROMO_CREATE/UPDATE/DELETE`, `USER_UPDATE`, `REFUND_APPROVE`, `REFUND_REJECT`, `LATE_CALLBACK_ON_EXPIRED_ORDER` |
| `entity_type` / `entity_id` | `VARCHAR` | NOT NULL | Jenis & ID entitas sasaran |
| `before_payload` / `after_payload` | `JSONB` | NULL | Snapshot state sebelum & sesudah mutasi (tanpa `password_hash`/token) |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | UTC timestamp |

---

## 3. Tabel Ringkas Batas Nilai (*Boundary Values*) untuk BVA

| Parameter / Aturan | Nilai Minimum Sah | Nilai Maksimum Sah | Respons di Luar Batas |
|---|---|---|---|
| Password (`register` / `change-password`) | `8` karakter (**wajib huruf + angka**) | `128` karakter | `422 VALIDATION_ERROR` |
| Kegagalan login beruntun (`BR-08`) | `1..4` kali gagal (`401`) | Gagal ke-`5` mengunci **`15 menit` (`900s`)** | `423 AUTH_LOCKED` |
| Access Token / Refresh Token TTL | — | Access: **`15 menit` (`900s`)**; Refresh: **`7 hari` (`604.800s`)** | `401 UNAUTHORIZED` |
| Top-up per transaksi (`BR-18`) | `10_000` (`Rp10.000`) | `10_000_000` (`Rp10.000.000`) | `422 PAYMENT_AMOUNT_OUT_OF_RANGE` |
| Akumulasi top-up harian per user (`BR-18`) | — | `20_000_000` (`Rp20.000.000` / hari kalender UTC) | `422 PAYMENT_AMOUNT_OUT_OF_RANGE` |
| Panjang `Idempotency-Key` | `1` karakter non-spasi | `128` karakter | `422 VALIDATION_ERROR` |
| Umur `PENDING_PAYMENT` (`BR-04`) | `0` detik | `< 15 menit` (`899s` sah; `>= 900s` expired) | `409 INVALID_STATE_TRANSITION` (pasca auto-expire) |
| Promo `PERCENT` `value` (`bps`) | `1` bps (`0,01%`) | `10_000` bps (`100,00%`) | `422 VALIDATION_ERROR` |
| Jendela waktu promo `[valid_from, valid_to]` | `now == valid_from` (inklusif) | `now == valid_to` (inklusif) | `422 PROMO_EXPIRED` |
| Jendela waktu pengajuan refund (`BR-05`) | `0` detik sejak `paid_at` | **`7 hari` (`604.800s`) inklusif** (`>= 604.801s` ditolak) | `422 REFUND_WINDOW_EXPIRED` |
| Plafon approve refund oleh `CS` (`BR-06`) | `1` (`Rp1`) | **`500_000` (`Rp500.000`) inklusif** (`>= 500_001` ditolak) | `403 REFUND_LIMIT_EXCEEDED` |
| Panjang `reason` pengajuan/reject refund | `1` karakter non-spasi | `1000` karakter | `422 VALIDATION_ERROR` |
| Paginasi `page` & `page_size` | `page >= 1`, `page_size >= 1` | `page_size <= 100` (default `20`) | `422 VALIDATION_ERROR` |
