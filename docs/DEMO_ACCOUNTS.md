# Demo Accounts & Seeded Dataset Reference (`docs/DEMO_ACCOUNTS.md`)

Dokumen ini merinci seluruh kredensial akun demo, saldo awal, promo, dan struktur 50 order yang dihasilkan secara idempoten oleh skrip [`scripts/seed.py`](../scripts/seed.py) (`npm run seed`) pada Fase 13 (`ADR-018`).

> **Peringatan Keamanan:** Seluruh password di bawah ini **hanya untuk lingkungan lokal, staging, dan demo portofolio**. Jangan pernah memakai kredensial ini pada sistem dengan data riil.

---

## 1. Cara Menjalankan Seed Demo

```bash
# Lokal (Docker Compose)
npm run seed
# atau langsung di dalam container backend:
docker compose exec -T backend python /scripts/seed.py
```

Skrip bersifat **idempoten** dan menjaga invariant `BR-09` (`wallets.balance == SUM(wallet_ledger.amount)`): menjalankannya berulang kali tidak akan menggandakan user, produk, promo, mutasi wallet, maupun ke-50 order demo.

> **Perbedaan `scripts/seed.py` vs `POST /test/reset`:**
> - `scripts/seed.py`: Mengisi dataset demo lengkap (**1 Admin, 2 CS, 10 Customer, 30 Produk, 5 Promo, 50 Order**).
> - `POST /test/reset`: Mengosongkan DB dan hanya mengisi dataset baseline minimal (**1 Admin, 1 CS, 1 Customer bersaldo Rp0, 30 Produk, 5 Promo, 0 Order**) agar eksekusi test otomatis Playwright/API selalu mulai dari kondisi nol yang bersih (`ADR-015`).

---

## 2. Kredensial Staf (`1 ADMIN` & `2 CS`)

Password seragam seluruh akun demo: **`Password123`**

| Role | Email | Nama Lengkap | Kegunaan Uji / Demo |
| :--- | :--- | :--- | :--- |
| `ADMIN` | `admin@nusabill.test` | Admin NusaBill | CRUD produk & promo, kelola user, lihat audit log, approve refund tanpa batas nominal (`> Rp500.000`) |
| `CS` | `cs@nusabill.test` | CS NusaBill | Cari customer, buat order & ajukan refund atas nama customer, approve refund `<= Rp500.000` |
| `CS` | `cs2@nusabill.test` | Siti Rahma (CS) | Akun CS kedua untuk menguji *Segregation of Duties* (`BR-23`: CS #1 mengajukan refund atas nama customer, CS #2 memutus approve/reject) |

---

## 3. Kredensial Pelanggan (`10 CUSTOMER`)

Password seragam: **`Password123`**. Setiap akun memiliki saldo aktif siap belanja (di luar dana historis yang sudah terpakai untuk order demo berstatus `PAID`/pasca-bayar).

| # | Email | Nama Lengkap | Pendanaan Saldo Awal Siap Belanja | Catatan Saldo Akhir Pasca Seed Demo |
| :---: | :--- | :--- | ---: | :--- |
| 1 | `customer@nusabill.test` | Customer NusaBill | Rp 350.000 | Ditambah kredit refund bila memiliki order demo `REFUNDED` |
| 2 | `budi.santoso@nusabill.test` | Budi Santoso | Rp 500.000 | Siap uji pembelian paket menengah |
| 3 | `citra.lestari@nusabill.test` | Citra Lestari | Rp 250.000 | Siap uji promo `HEMAT10` & `POTONG15RB` |
| 4 | `dimas.pratama@nusabill.test` | Dimas Pratama | Rp 750.000 | Siap uji promo `SULTAN25` (`min_spend` Rp300.000) |
| 5 | `eka.putri@nusabill.test` | Eka Putri | Rp 150.000 | Siap uji pembelian pulsa & data harian |
| 6 | `fajar.nugroho@nusabill.test` | Fajar Nugroho | Rp 400.000 | Siap uji order & pengajuan refund |
| 7 | `gita.permata@nusabill.test` | Gita Permata | Rp 300.000 | Siap uji multi-item order |
| 8 | `hendra.wijaya@nusabill.test` | Hendra Wijaya | Rp 1.200.000 | Siap uji pembelian `VOUCHER-BELANJA-500K` & eskalasi refund Admin `> Rp500.000` |
| 9 | `indah.kusuma@nusabill.test` | Indah Kusuma | Rp 200.000 | Memiliki sampel order demo `REFUNDED` |
| 10 | `joko.susilo@nusabill.test` | Joko Susilo | Rp 80.000 | Cocok untuk menguji penolakan `409 INSUFFICIENT_BALANCE` pada paket mahal |

---

## 4. Ringkasan Dataset Katalog, Promo, & 50 Order Demo

1. **30 Produk Katalog Aktif:** `10 DATA`, `10 PULSA`, dan `10 VOUCHER` (rentang harga `Rp 8.000` s/d `Rp 500.000`; rincian di [`docs/CATALOG_RULES.md`](./CATALOG_RULES.md)).
2. **5 Kode Promo Standar:**
   - `HEMAT10` (`PERCENT`, `1000 bps` = 10%, maks Rp25.000, min belanja Rp20.000, aktif)
   - `POTONG15RB` (`FIXED`, Rp15.000, min belanja Rp50.000, aktif)
   - `EXPIRED20` (kedaluwarsa -> memicu `422 PROMO_EXPIRED`)
   - `HABIS50` (kuota habis `10/10` -> memicu `422 PROMO_QUOTA_EXHAUSTED`)
   - `SULTAN25` (`PERCENT`, `2500 bps` = 25%, min belanja tinggi Rp300.000 -> memicu `422 PROMO_MIN_SPEND` pada keranjang kecil)
3. **50 Order Demo (`demo-seed-order-01` s/d `demo-seed-order-50`):**
   - Terbagi merata **5 order untuk masing-masing dari 10 status siklus hidup**: `DRAFT`, `PENDING_PAYMENT`, `PAID`, `PROCESSING`, `COMPLETED`, `CANCELLED`, `EXPIRED`, `REFUND_REQUESTED`, `REFUNDED`, dan `REFUND_REJECTED`.
   - Seluruh 30 order yang berstatus `PAID` maupun pasca-bayar dilengkapi nomor urut `Invoice` (`NB-YYYYMM-XXXXXX`), `PaymentAttempt(PAID)`, `PaymentEvent`, dan baris `WalletLedger` yang konsisten.
   - Seluruh order berstatus `REFUNDED` dan `REFUND_REJECTED` dilengkapi catatan keputusan di `refunds` (`decided_by != requested_by`, mematuhi batas nominal CS `Rp500.000` vs Admin) dan entri forensik di `audit_logs`.
