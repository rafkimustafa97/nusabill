# Katalog Data Awal & Seed Pengujian (`docs/TEST_DATA_CATALOG.md`)

Dokumen ini mendokumentasikan seluruh dataset deterministik NusaBill dari tiga mekanisme penyediaan data ([`docs/DEMO_ACCOUNTS.md`](./DEMO_ACCOUNTS.md), [`docs/TEST_HOOKS.md`](./TEST_HOOKS.md), dan `backend/app/services/seed_service.py`):
1. **Baseline Reset (`POST /test/reset`)** — mengosongkan ke-14 tabel (`TRUNCATE`), mereset `clock_offset_seconds = 0`, `payment_mode = "success"`, dan runtime bug overrides, lalu men-seed **3 akun dasar + 30 produk + 5 promo + 0 order**.
2. **CLI Demo Seed (`npm run seed` / `python /scripts/seed.py`)** — men-seed secara idempoten **1 Admin + 2 CS + 10 Customer + 30 Produk + 5 Promo + 50 Order (`5` per status)** dengan menjaga invarian `wallets.balance == SUM(wallet_ledger.amount)`.
3. **Custom Scenario Seed (`POST /test/seed`)** — membuat `users` (+ `initial_balance`), `promos`, dan `orders` (di salah satu dari `10` status beserta `paid_age_seconds`, `Invoice`, `PaymentAttempt`, dan `Refund`) dalam satu request atomik.

---

## 1. Perbandingan `POST /test/reset` vs `scripts/seed.py`

| Komponen | Setelah `POST /test/reset` | Setelah `npm run seed` (`scripts/seed.py`) |
|---|---|---|
| Password Default Seluruh Akun | **`Password123`** | **`Password123`** |
| Akun `ADMIN` | `1` (`admin@nusabill.test`) | `1` (`admin@nusabill.test`) |
| Akun `CS` | `1` (`cs@nusabill.test`) | `2` (`cs@nusabill.test`, `cs2@nusabill.test` untuk uji SoD `BR-23`) |
| Akun `CUSTOMER` | `1` (`customer@nusabill.test`, saldo `Rp 0`, `0` ledger) | `10` pelanggan bersaldo siap belanja `Rp 80.000` s/d `Rp 1.200.000` |
| Katalog Produk | `30` produk aktif (`10 DATA`, `10 PULSA`, `10 VOUCHER`) | `30` produk aktif yang sama |
| Kode Promo | `5` promo standar (`HEMAT10`, `POTONG15RB`, `EXPIRED20`, `HABIS50`, `SULTAN25`) | `5` promo standar yang sama |
| Order & Dokumen Terkait | `0` order | `50` order (`demo-seed-order-01..50`, tepat `5` order untuk tiap dari `10` `OrderStatus`) |

---

## 2. Daftar Lengkap `13` Akun Demo (`scripts/seed.py`)

Password seragam: **`Password123`** (tiga akun pertama juga merupakan akun baseline `POST /test/reset`, dengan perbedaan bahwa pada `/test/reset` saldo `customer@nusabill.test` mulai dari `Rp 0`).

| # | Role | Email | Nama Lengkap | Pendanaan Saldo Awal Demo | Tujuan Pengujian / Demo |
|---:|---|---|---|---:|---|
| 1 | `ADMIN` | `admin@nusabill.test` | Admin NusaBill | — | CRUD produk/promo, kelola user, audit log, approve refund `> Rp500.000` |
| 2 | `CS` | `cs@nusabill.test` | CS NusaBill | — | Cari customer, buat order & ajukan refund on-behalf, approve `<= Rp500.000` |
| 3 | `CS` | `cs2@nusabill.test` | Siti Rahma (CS) | — | Pasangan *Segregation of Duties* (`BR-23`) bagi `cs@nusabill.test` |
| 4 | `CUSTOMER` | `customer@nusabill.test` | Customer NusaBill | `Rp 350.000` | Akun utama pelanggan (pada `/test/reset` mulai `Rp 0`) |
| 5 | `CUSTOMER` | `budi.santoso@nusabill.test` | Budi Santoso | `Rp 500.000` | Pembelian paket menengah |
| 6 | `CUSTOMER` | `citra.lestari@nusabill.test` | Citra Lestari | `Rp 250.000` | Uji promo `HEMAT10` & `POTONG15RB` |
| 7 | `CUSTOMER` | `dimas.pratama@nusabill.test` | Dimas Pratama | `Rp 750.000` | Uji promo `SULTAN25` (`min_spend` `Rp300.000`) |
| 8 | `CUSTOMER` | `eka.putri@nusabill.test` | Eka Putri | `Rp 150.000` | Pembelian pulsa & data harian |
| 9 | `CUSTOMER` | `fajar.nugroho@nusabill.test` | Fajar Nugroho | `Rp 400.000` | Order & pengajuan refund |
| 10 | `CUSTOMER` | `gita.permata@nusabill.test` | Gita Permata | `Rp 300.000` | Keranjang multi-item |
| 11 | `CUSTOMER` | `hendra.wijaya@nusabill.test` | Hendra Wijaya | `Rp 1.200.000` | Pembelian `VOUCHER-BELANJA-500K` & eskalasi refund Admin `> Rp500.000` |
| 12 | `CUSTOMER` | `indah.kusuma@nusabill.test` | Indah Kusuma | `Rp 200.000` | Sampel order demo `REFUNDED` |
| 13 | `CUSTOMER` | `joko.susilo@nusabill.test` | Joko Susilo | `Rp 80.000` | Uji penolakan `409 INSUFFICIENT_BALANCE` pada produk mahal |

---

## 3. Katalog `30` Produk Standar (`SEED_PRODUCTS`)

Seluruh `30` produk berstatus `active = true` (`10 DATA`, `10 PULSA`, `10 VOUCHER`):

### 3.1 Kategori `DATA` (`10` SKU)
`DATA-HARIAN-1GB` (`8000`, `1d`), `DATA-HARIAN-3GB` (`15000`, `3d`), `DATA-MINGGUAN-5GB` (`25000`, `7d`), `DATA-MINGGUAN-10GB` (`40000`, `7d`), `DATA-BULANAN-10GB` (`50000`, `30d`), `DATA-BULANAN-25GB` (`85000`, `30d`), `DATA-BULANAN-50GB` (`135000`, `30d`), `DATA-BULANAN-100GB` (`210000`, `30d`), `DATA-MALAM-15GB` (`22000`, `30d`), `DATA-ROAMING-ASIA-5GB` (`175000`, `7d`).

### 3.2 Kategori `PULSA` (`10` SKU)
`PULSA-REG-5K` (`6500`, `7d`), `PULSA-REG-10K` (`11500`, `15d`), `PULSA-REG-15K` (`16500`, `20d`), `PULSA-REG-20K` (`21500`, `30d`), `PULSA-REG-25K` (`25000`, `30d`), `PULSA-REG-50K` (`50000`, `45d`), `PULSA-REG-75K` (`75000`, `60d`), `PULSA-REG-100K` (`100000`, `60d`), `PULSA-REG-150K` (`150000`, `90d`), `PULSA-REG-200K` (`200000`, `120d`).

### 3.3 Kategori `VOUCHER` (`10` SKU)
`VOUCHER-PLN-20K` (`21500`, `365d`), `VOUCHER-PLN-50K` (`51500`, `365d`), `VOUCHER-PLN-100K` (`101500`, `365d`), `VOUCHER-PLN-200K` (`201500`, `365d`), `VOUCHER-GAME-25K` (`25000`, `180d`), `VOUCHER-GAME-50K` (`50000`, `180d`), `VOUCHER-GAME-100K` (`100000`, `180d`), `VOUCHER-STREAM-30D` (`59000`, `30d`), `VOUCHER-MUSIK-30D` (`49000`, `30d`), `VOUCHER-BELANJA-500K` (`500000`, `365d`).

---

## 4. Katalog `5` Kode Promo Standar (`SEED_PROMOS`)

| # | `code` | `discount_type` | `value` | `max_discount` | `min_spend` | `quota` / `used` | Kondisi Waktu (`valid_from..valid_to`) | `active` | Perilaku Uji Utama |
|---:|---|---|---:|---:|---:|---|---|---|---|
| 1 | `HEMAT10` | `PERCENT` | `1000` (`10%`) | `25000` (`Rp25.000`) | `20000` (`Rp20.000`) | `100` / `0` | Aktif | `true` | Diskon `10%` floor dengan cap `Rp25.000` |
| 2 | `POTONG15RB` | `FIXED` | `15000` (`Rp15.000`) | `NULL` | `50000` (`Rp50.000`) | `50` / `0` | Aktif | `true` | Potongan tetap `Rp15.000` |
| 3 | `EXPIRED20` | `PERCENT` | `2000` (`20%`) | `30000` | `20000` | `50` / `0` | **Kedaluwarsa (`valid_to` = H-1)** | `true` | Memicu `422 PROMO_EXPIRED` (disasar `BUG_PROMO_EXPIRED_OK`) |
| 4 | `HABIS50` | `PERCENT` | `5000` (`50%`) | `50000` | `50000` | **`10` / `10` (Penuh)** | Aktif | `true` | Memicu `422 PROMO_QUOTA_EXHAUSTED` |
| 5 | `SULTAN25` | `PERCENT` | `2500` (`25%`) | `100000` | **`300000` (`Rp300.000`)** | `30` / `0` | Aktif | `true` | Memicu `422 PROMO_MIN_SPEND` pada belanja `< Rp300.000` |

---

## 5. Resep Deklaratif `POST /test/seed` untuk Otomasi

`POST /test/seed` memungkinkan fixture Playwright/API membuat state kompleks dalam 1 HTTP call tanpa lewat langkah UI bertahap:
- `users[]`: `{key?, email?, password?: "Password123", full_name?, role?: "CUSTOMER"|"CS"|"ADMIN", status?: "ACTIVE"|"SUSPENDED", initial_balance?: int}`
- `promos[]`: `{key?, code, discount_type: "PERCENT"|"FIXED", value, max_discount?, min_spend?, quota?, used?, valid_from?, valid_to?, active?}`
- `orders[]`: `{customer_key|customer_email|customer_id, items: [{sku|product_id, qty}], status: <salah satu dari 10 OrderStatus>, promo_key|promo_code|promo_id?, paid_age_seconds?: int, refund_reason?, decision_reason?}`
