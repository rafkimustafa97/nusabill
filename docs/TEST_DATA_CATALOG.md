# Katalog Data Awal & Seed Pengujian (TEST_DATA_CATALOG) — NusaBill (Tahap A)

Dokumen ini mendokumentasikan seluruh dataset deterministik yang tersedia di NusaBill dari tiga mekanisme penyediaan data:
1. **CLI Demo Seed (`python -m scripts.seed` / `npm run seed`)** — mengisi `1` Admin, `2` CS, `10` Customer, `30` Produk, `5` Promo, dan `50` histori Order lintas seluruh `10` status (`backend/scripts/seed.py`).
2. **Baseline Reset (`POST /test/reset`)** — mengosongkan seluruh tabel, mereset jam virtual/mode pembayaran/flag bug, lalu menanam baseline ringkas (`3` akun utama + opsional `30` produk & `5` promo bila `seed_catalog: true`, default `true`).
3. **Custom Scenario Seed (`POST /test/seed`)** — menanam user, saldo wallet, produk, atau promo kustom secara deklaratif untuk kebutuhan fixture terisolasi (`backend/app/services/test_hook_service.py`).

---

## 1. Perbandingan Dataset `POST /test/reset` vs `scripts/seed.py`

| Komponen Data | Setelah `POST /test/reset` (`seed_catalog=true`) | Setelah `python -m scripts.seed` (Demo Lengkap) |
|---|---|---|
| Akun `ADMIN` | `1` (`admin@nusabill.local`) | `1` (`admin@nusabill.test`) |
| Akun `CS` | `1` (`cs@nusabill.local`) | `2` (`cs1@nusabill.test`, `cs2@nusabill.test`) |
| Akun `CUSTOMER` | `1` (`customer@nusabill.local`, saldo `Rp 0`) | `10` (`customer1..10@nusabill.test`, saldo bersih `Rp 120.000` s/d `Rp 1.483.500`) |
| Katalog Produk | `30` produk standar (`SEED_PRODUCTS`) | `30` produk standar yang sama (`SEED_PRODUCTS`) |
| Kode Promo | `5` promo standar (`SEED_PROMOS`) | `5` promo standar yang sama (`SEED_PROMOS`) |
| Histori Order Demo | `0` order (bersih) | `50` order (`demo-seed-order-01` s/d `demo-seed-order-50`) + ledger, payment attempts, invoices, refunds |

---

## 2. Katalog Akun Pengguna

### 2.1 Akun Baseline `POST /test/reset` (`backend/app/services/test_hook_service.py`)

| Role | Email | Password Default | Status `active` | Saldo Awal Wallet |
|---|---|---|---|---:|
| `ADMIN` | `admin@nusabill.local` | `Admin123!` | `true` | *(Tidak punya wallet — `BR-01`)* |
| `CS` | `cs@nusabill.local` | `CsStaff123!` | `true` | *(Tidak punya wallet — `BR-01`)* |
| `CUSTOMER` | `customer@nusabill.local` | `Customer123!` | `true` | `Rp 0` |

### 2.2 Akun Demo `python -m scripts.seed` (`backend/scripts/seed.py`)

Password default di lingkungan lokal/dev (jika env `DEMO_*_PASSWORD` tidak di-override):
- Admin: `AdminNusa2026!`
- CS: `CsNusa2026!`
- Customer: `CustNusa2026!`

| # | Role | Email | Nama Lengkap | `active` | Top-Up Awal Demo (`demo-seed-topup-NN`) | Catatan Saldo Akhir |
|---:|---|---|---|---|---:|---|
| 1 | `ADMIN` | `admin@nusabill.test` | `Admin Utama NusaBill` | `true` | — | Tanpa wallet |
| 2 | `CS` | `cs1@nusabill.test` | `Sari CS NusaBill` | `true` | — | Tanpa wallet (pembuat/approver sebagian sampel refund) |
| 3 | `CS` | `cs2@nusabill.test` | `Dimas CS NusaBill` | `true` | — | Tanpa wallet (pasangan SoD `BR-23` untuk `cs1`) |
| 4 | `CUSTOMER` | `customer1@nusabill.test` | `Budi Santoso` | `true` | `Rp 1.500.000` | Dikurangi order demo `PAID`/`COMPLETED`/`REFUND_*` & ditambah `REFUNDED` |
| 5 | `CUSTOMER` | `customer2@nusabill.test` | `Siti Rahma` | `true` | `Rp 1.250.000` | Konsisten dengan `SUM(wallet_ledger.amount)` |
| 6 | `CUSTOMER` | `customer3@nusabill.test` | `Andi Pratama` | `true` | `Rp 900.000` | Konsisten dengan `SUM(wallet_ledger.amount)` |
| 7 | `CUSTOMER` | `customer4@nusabill.test` | `Dewi Lestari` | `true` | `Rp 750.000` | Konsisten dengan `SUM(wallet_ledger.amount)` |
| 8 | `CUSTOMER` | `customer5@nusabill.test` | `Rizky Fauzan` | `true` | `Rp 1.100.000` | Konsisten dengan `SUM(wallet_ledger.amount)` |
| 9 | `CUSTOMER` | `customer6@nusabill.test` | `Maya Putri` | `true` | `Rp 650.000` | Konsisten dengan `SUM(wallet_ledger.amount)` |
| 10 | `CUSTOMER` | `customer7@nusabill.test` | `Fajar Nugroho` | `true` | `Rp 1.800.000` | Konsisten dengan `SUM(wallet_ledger.amount)` |
| 11 | `CUSTOMER` | `customer8@nusabill.test` | `Nadia Kusuma` | `true` | `Rp 500.000` | Konsisten dengan `SUM(wallet_ledger.amount)` |
| 12 | `CUSTOMER` | `customer9@nusabill.test` | `Hendra Wijaya` | `true` | `Rp 950.000` | Konsisten dengan `SUM(wallet_ledger.amount)` |
| 13 | `CUSTOMER` | `customer10@nusabill.test` | `Laras Permata` | `true` | `Rp 300.000` | Konsisten dengan `SUM(wallet_ledger.amount)` |

---

## 3. Katalog Lengkap `30` Produk Standar (`SEED_PRODUCTS`)

Seluruh `30` produk ditanam dengan `active = true` (`10` `DATA`, `10` `PULSA`, `10` `VOUCHER`) dari `backend/app/services/catalog_service.py`:

### 3.1 Kategori `DATA` (`10` Produk)
| # | SKU | Nama Produk | Harga (`Rp`) | Masa Aktif (`validity_days`) |
|---:|---|---|---:|---:|
| 1 | `DATA-HARIAN-1GB` | Paket Data Harian 1GB | `8.000` (`8000`) | `1` |
| 2 | `DATA-HARIAN-3GB` | Paket Data Harian 3GB | `15.000` (`15000`) | `3` |
| 3 | `DATA-MINGGUAN-5GB` | Paket Data Mingguan 5GB | `25.000` (`25000`) | `7` |
| 4 | `DATA-MINGGUAN-10GB` | Paket Data Mingguan 10GB | `40.000` (`40000`) | `7` |
| 5 | `DATA-BULANAN-10GB` | Paket Data Bulanan 10GB | `50.000` (`50000`) | `30` |
| 6 | `DATA-BULANAN-25GB` | Paket Data Bulanan 25GB | `85.000` (`85000`) | `30` |
| 7 | `DATA-BULANAN-50GB` | Paket Data Bulanan 50GB | `135.000` (`135000`) | `30` |
| 8 | `DATA-BULANAN-100GB` | Paket Data Bulanan 100GB | `210.000` (`210000`) | `30` |
| 9 | `DATA-MALAM-15GB` | Paket Data Kuota Malam 15GB | `22.000` (`22000`) | `30` |
| 10 | `DATA-ROAMING-ASIA-5GB` | Paket Data Roaming Asia 5GB | `175.000` (`175000`) | `7` |

### 3.2 Kategori `PULSA` (`10` Produk)
| # | SKU | Nama Produk | Harga (`Rp`) | Masa Aktif (`validity_days`) |
|---:|---|---|---:|---:|
| 11 | `PULSA-REG-5K` | Pulsa Reguler 5.000 | `6.500` (`6500`) | `7` |
| 12 | `PULSA-REG-10K` | Pulsa Reguler 10.000 | `11.500` (`11500`) | `15` |
| 13 | `PULSA-REG-15K` | Pulsa Reguler 15.000 | `16.500` (`16500`) | `20` |
| 14 | `PULSA-REG-20K` | Pulsa Reguler 20.000 | `21.500` (`21500`) | `30` |
| 15 | `PULSA-REG-25K` | Pulsa Reguler 25.000 | `25.000` (`25000`) | `30` |
| 16 | `PULSA-REG-50K` | Pulsa Reguler 50.000 | `50.000` (`50000`) | `45` |
| 17 | `PULSA-REG-75K` | Pulsa Reguler 75.000 | `75.000` (`75000`) | `60` |
| 18 | `PULSA-REG-100K` | Pulsa Reguler 100.000 | `100.000` (`100000`) | `60` |
| 19 | `PULSA-REG-150K` | Pulsa Reguler 150.000 | `150.000` (`150000`) | `90` |
| 20 | `PULSA-REG-200K` | Pulsa Reguler 200.000 | `200.000` (`200000`) | `120` |

### 3.3 Kategori `VOUCHER` (`10` Produk)
| # | SKU | Nama Produk | Harga (`Rp`) | Masa Aktif (`validity_days`) |
|---:|---|---|---:|---:|
| 21 | `VOUCHER-PLN-20K` | Token Listrik PLN 20.000 | `21.500` (`21500`) | `365` |
| 22 | `VOUCHER-PLN-50K` | Token Listrik PLN 50.000 | `51.500` (`51500`) | `365` |
| 23 | `VOUCHER-PLN-100K` | Token Listrik PLN 100.000 | `101.500` (`101500`) | `365` |
| 24 | `VOUCHER-PLN-200K` | Token Listrik PLN 200.000 | `201.500` (`201500`) | `365` |
| 25 | `VOUCHER-GAME-25K` | Voucher Game Digital 25.000 | `25.000` (`25000`) | `180` |
| 26 | `VOUCHER-GAME-50K` | Voucher Game Digital 50.000 | `50.000` (`50000`) | `180` |
| 27 | `VOUCHER-GAME-100K` | Voucher Game Digital 100.000 | `100.000` (`100000`) | `180` |
| 28 | `VOUCHER-STREAM-30D` | Voucher Streaming Film 30 Hari | `59.000` (`59000`) | `30` |
| 29 | `VOUCHER-MUSIK-30D` | Voucher Musik Premium 30 Hari | `49.000` (`49000`) | `30` |
| 30 | `VOUCHER-BELANJA-500K` | Voucher Belanja Retail 500.000 | `500.000` (`500000`) | `365` |

---

## 4. Katalog `5` Kode Promo Standar (`SEED_PROMOS`)

Didefinisikan di `backend/app/services/promo_service.py` dengan karakteristik penguji batas yang sengaja dibedakan (persen dengan cap, nominal tetap, promo kedaluwarsa, kuota sempit, dan promo nonaktif):

| # | `code` | `promo_type` | `value` | `min_subtotal` | `max_discount` | `max_uses` | Jendela `valid_from` .. `valid_until` (relatif waktu seed) | `active` | Karakteristik Utama |
|---:|---|---|---:|---:|---:|---:|---|---|---|
| 1 | `HEMAT10` | `PERCENT` | `1000` (`10%`) | `50000` (`Rp 50.000`) | `25000` (`Rp 25.000`) | `100` | `now - 30d` .. `now + 180d` | `true` | Diskon `10%` floor dengan plafon potongan `Rp 25.000` |
| 2 | `POTONG15K` | `FIXED` | `15000` (`Rp 15.000`) | `75000` (`Rp 75.000`) | `NULL` | `50` | `now - 15d` .. `now + 90d` | `true` | Potongan tetap `Rp 15.000` |
| 3 | `FLASH50` | `PERCENT` | `5000` (`50%`) | `100000` (`Rp 100.000`) | `60000` (`Rp 60.000`) | `2` | `now - 7d` .. `now + 30d` | `true` | Kuota sangat kecil (`max_uses = 2`) untuk kondisi habis kuota / balapan |
| 4 | `EXPIRED20` | `PERCENT` | `2000` (`20%`) | `20000` (`Rp 20.000`) | `20000` (`Rp 20.000`) | `20` | `now - 60d` .. `now - 1d` | `true` | Sengaja sudah lewat `valid_until` (`409 PROMO_EXPIRED`) |
| 5 | `NONAKTIF5K` | `FIXED` | `5000` (`Rp 5.000`) | `10000` (`Rp 10.000`) | `NULL` | `NULL` | `now - 10d` .. `now + 60d` | `false` | Sengaja `active = false` (`409 PROMO_NOT_APPLICABLE`) |

---

## 5. Distribusi `50` Order Demo (`scripts/seed.py`)

Saat `python -m scripts.seed` dijalankan, sistem membuat `50` order deterministik menggunakan `idempotency_key` `demo-seed-order-01` s/d `demo-seed-order-50` yang tersebar merata pada `customer1`..`customer10` dan mencakup seluruh `10` nilai `OrderStatus`:

| Rentang `idempotency_key` | Jumlah | Status Akhir Order | Artefak Terkait yang Ikut Terbentuk |
|---|---:|---|---|
| `demo-seed-order-01` .. `05` | `5` | `DRAFT` | `orders` + `order_items` (sebagian dengan promo `HEMAT10`) |
| `demo-seed-order-06` .. `11` | `6` | `PENDING_PAYMENT` | `submitted_at` & `expires_at` aktif (`+30m`) |
| `demo-seed-order-12` .. `19` | `8` | `PAID` | `payment_attempts` (`PAID`), debit `wallet_ledger` (`ORDER_PAYMENT`), `invoices` (`INV-...`) |
| `demo-seed-order-20` .. `24` | `5` | `PROCESSING` | Seperti `PAID` + transisi staf ke `PROCESSING` |
| `demo-seed-order-25` .. `34` | `10` | `COMPLETED` | Seperti `PROCESSING` + transisi staf ke `COMPLETED` |
| `demo-seed-order-35` .. `39` | `5` | `CANCELLED` | Dibatalkan dari `DRAFT` / `PENDING_PAYMENT` |
| `demo-seed-order-40` .. `43` | `4` | `EXPIRED` | Order `PENDING_PAYMENT` yang telah kedaluwarsa |
| `demo-seed-order-44` .. `46` | `3` | `REFUND_REQUESTED` | Baris `refunds` aktif (`status = REQUESTED`) siap diputuskan di UI CS/Admin (termasuk sampel `<= Rp 500.000` dan sampel `>= Rp 500.000`) |
| `demo-seed-order-47` .. `48` | `2` | `REFUNDED` | Baris `refunds` (`APPROVED`, mematuhi `decided_by != requested_by`) + kredit `wallet_ledger` (`REFUND`) |
| `demo-seed-order-49` .. `50` | `2` | `REFUND_REJECTED` | Baris `refunds` (`REJECTED`, mematuhi `decided_by != requested_by`, tanpa kredit wallet) |

---

## 6. Kapabilitas `POST /test/seed` untuk Fixture Kustom

Endpoint `POST /test/seed` (wajib header `X-Test-Secret`) menerima payload opsional untuk menyuntikkan entitas tambahan secara idempoten (berdasarkan `email`, `sku`, atau `code`):
- `users`: daftar `{email, password, full_name, role, active, wallet_balance}` — bila `role == "CUSTOMER"` dan `wallet_balance > 0`, otomatis membuat entri `wallet_ledger` bertipe `TOPUP` sehingga invarian `balance == SUM(ledger)` selalu terjaga.
- `products`: daftar `{sku, name, category, price, validity_days, description, active}`.
- `promos`: daftar `{code, promo_type, value, min_subtotal, max_discount, max_uses, valid_from, valid_until, active}`.
