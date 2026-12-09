# Promotional Discount Rules & Calculation Matrix (`docs/PROMO_RULES.md`)

Dokumen ini mendefinisikan rumus perhitungan diskon promo dalam integer Rupiah & basis points (`bps`), aturan pembulatan `floor`, urutan prioritas validasi (`BR-03`), siklus konsumsi/pengembalian kuota (`ADR-002`, `ADR-010`), dan tabel referensi 15 skenario perhitungan nilai batas.

---

## 1. Rumus Perhitungan & Pembulatan `floor` (`ADR-002`)

Seluruh perhitungan promo dilakukan dengan **aritmetika integer murni** (tanpa `float`):

1. **`PERCENT` (Basis Points `bps`, `1..10000`, di mana `10000` = `100,00%`, `1000` = `10,00%`, `75` = `0,75%`):**
   - **Pembulatan Selalu ke Bawah (`floor`):**
     $$\text{raw\_discount} = \left\lfloor \frac{\text{subtotal} \times \text{value}}{10000} \right\rfloor = (\text{subtotal} \times \text{value}) \mathbin{//} 10000$$
   - **Batas Maksimum Opsional (`max_discount`):**
     - Jika `max_discount` ada (`IS NOT NULL`): `capped = min(raw_discount, max_discount)`
     - Jika `max_discount` kosong (`NULL`): `capped = raw_discount`
   - **Batas Atas Subtotal:** `discount = min(capped, subtotal)`
2. **`FIXED` (Integer Rupiah, `value > 0`, `max_discount` wajib `NULL`):**
   - `discount = min(value, subtotal)` *(potongan tidak pernah melebihi subtotal).*
3. **Total Tagihan Pokok Order (`ADR-004`):**
   - `orders.total = subtotal - discount` *(selalu `>= 0`; biaya metode pembayaran tidak disimpan pada `orders`).*

---

## 2. Urutan Prioritas Validasi & Kode Error Spesifik (`BR-03` & `ADR-010`)

Saat sebuah promo melanggar lebih dari satu syarat sekaligus (misalnya sudah `active=false` **dan** sudah `valid_to` lewat), sistem mengevaluasi syarat dalam **urutan prioritas tetap** berikut dan mengembalikan error pertama yang gagal:

| Urutan | Syarat yang Diperiksa | Kondisi Gagal | Status HTTP | Kode Error |
| --- | --- | --- | --- | --- |
| **1** | Keberadaan & Status Aktif | Kode tidak ditemukan (case-insensitive) **atau** `active == false` | `404` | `NOT_FOUND` |
| **2** | Masa Berlaku (Inklusif `[valid_from, valid_to]`) | `clock.now() < valid_from` **atau** `clock.now() > valid_to` | `422` | `PROMO_EXPIRED` |
| **3** | Ketersediaan Kuota | `used >= quota` | `422` | `PROMO_QUOTA_EXHAUSTED` |
| **4** | Minimum Belanja | `order.subtotal < min_spend` | `422` | `PROMO_MIN_SPEND` |

*(Catatan: sebelum memeriksa ke-4 aturan promo di atas, `POST /orders/{id}/apply-promo` dan `DELETE /orders/{id}/promo` terlebih dahulu memeriksa isolasi kepemilikan **BR-07** -> `404 NOT_FOUND` bila milik customer lain, serta memastikan status order masih `DRAFT` atau `PENDING_PAYMENT` belum expired -> `409 INVALID_STATE_TRANSITION` bila sudah `PAID`, `CANCELLED`, atau `EXPIRED`).*

---

## 3. Siklus Satu Promo per Order & Konsumsi Kuota Atomik

1. **Saat `POST /orders/{id}/apply-promo`:**
   - Hanya satu promo yang terpasang pada satu order (`orders.promo_id`).
   - Memasang promo kedua pada order yang masih `DRAFT`/`PENDING_PAYMENT` langsung **menggantikan** promo pertama dan menghitung ulang `discount` serta `total`.
   - **`promos.used` TIDAK berubah saat `apply-promo`** (`docs/SPEC.md` Bagian 5).
2. **Saat `POST /orders/{id}/pay` (Konsumsi Atomik):**
   - Server mengunci baris dalam urutan tetap: **`1. Order (FOR UPDATE)` -> `2. Promo (FOR UPDATE)` -> `3. Wallet (FOR UPDATE)`**.
   - Promo divalidasi ulang terhadap `clock.now()`. Jika kuota baru saja dihabiskan pembeli lain (`used >= quota`) atau masa berlaku habis sebelum pembayaran, transaksi batal dengan kode error promo terkait (`422 PROMO_QUOTA_EXHAUSTED` / `PROMO_EXPIRED`) **tanpa memotong saldo wallet**.
   - Jika lolos, `promos.used += 1` di-commit bersama perubahan order menjadi `PAID`.
   - Jika promo menghasilkan diskon 100% (`orders.total == 0`), kuota promo tetap dikonsumsi (`used += 1`) dan order menjadi `PAID` tanpa membuat baris debit Rp0 di `wallet_ledger` maupun `payment_attempts` (`attempt_id = null`).
3. **Saat Refund Disetujui (`Fase 8`):**
   - Helper `release_promo_on_refund_in_tx()` menurunkan `promos.used -= 1` di bawah `SELECT ... FOR UPDATE`.

---

## 4. Kontrak Endpoint Promo

| Method & Path | Role | Fungsi | Sukses | Error (`code`: HTTP) |
| --- | --- | --- | --- | --- |
| `POST /orders/{id}/apply-promo` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Memasang / mengganti kode promo pada order sebelum `PAID` | `200 OK` (`OrderResponse`) | `NOT_FOUND` (`404` order orang lain / kode tidak ada / nonaktif), `INVALID_STATE_TRANSITION` (`409`), `PROMO_EXPIRED` (`422`), `PROMO_QUOTA_EXHAUSTED` (`422`), `PROMO_MIN_SPEND` (`422`) |
| `DELETE /orders/{id}/promo` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Melepas promo dari order sebelum `PAID` (`discount=0, total=subtotal`) | `200 OK` (`OrderResponse`) | `NOT_FOUND` (`404`), `INVALID_STATE_TRANSITION` (`409`) |
| `GET /admin/promos` | `ADMIN` | List promo berpaginasi (`q`, `active`, `page`, `page_size`) | `200 OK` (`PromoListResponse`) | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403`), `VALIDATION_ERROR` (`422`) |
| `GET /admin/promos/{id}` | `ADMIN` | Detail promo | `200 OK` (`PromoResponse`) | `NOT_FOUND` (`404`), `FORBIDDEN` (`403`) |
| `POST /admin/promos` | `ADMIN` | Buat promo baru + `AuditLog` `PROMO_CREATE` | `201 Created` | `CONFLICT` (`409` kode duplikat), `VALIDATION_ERROR` (`422`), `FORBIDDEN` (`403`) |
| `PUT /admin/promos/{id}` | `ADMIN` | Ubah promo (`quota >= used`) + `AuditLog` `PROMO_UPDATE` | `200 OK` | `NOT_FOUND` (`404`), `CONFLICT` (`409`), `VALIDATION_ERROR` (`422` termasuk `quota < used`) |
| `DELETE /admin/promos/{id}` | `ADMIN` | Soft delete (`active = false`) + `AuditLog` `PROMO_DELETE` | `200 OK` | `NOT_FOUND` (`404`), `FORBIDDEN` (`403`) |

---

## 5. Tabel Contoh Perhitungan & Nilai Batas (15 Skenario Referensi)

Seluruh 15 baris di bawah ini diuji secara otomatis di `backend/tests/test_promos.py`:

| No | Subtotal (Rp) | Tipe Promo | `value` (`bps` / `Rp`) | `max_discount` (Rp) | `min_spend` (Rp) | Perhitungan Mentah (`floor`) | Diskon Akhir (Rp) | Total Order Akhir (Rp) | Catatan Nilai Batas |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `50.000` | `PERCENT` | `1.000` (`10%`) | `null` | `20.000` | `(50000 * 1000) // 10000 = 5000` | **`5.000`** | **`45.000`** | Persen bulat tanpa `max_discount` |
| 2 | `300.000` | `PERCENT` | `1.000` (`10%`) | `25.000` | `20.000` | `30000`, kena cap `25000` | **`25.000`** | **`275.000`** | Persen tertahan batas `max_discount` |
| 3 | `250.000` | `PERCENT` | `1.000` (`10%`) | `25.000` | `20.000` | `25000 == max_discount` | **`25.000`** | **`225.000`** | Tepat di titik batas `raw == max_discount` |
| 4 | `15.555` | `PERCENT` | `1.000` (`10%`) | `null` | `0` | `(15555 * 1000) // 10000 = 1555.5 -> 1555` | **`1.555`** | **`14.000`** | Pembulatan `floor` pada `.5` (bukan `1.556`!) |
| 5 | `19.999` | `PERCENT` | `1.500` (`15%`) | `null` | `0` | `(19999 * 1500) // 10000 = 2999.85 -> 2999` | **`2.999`** | **`17.000`** | Pembulatan `floor` pada `.85` (bukan `3.000`!) |
| 6 | `9.999` | `PERCENT` | `1` (`0,01%`) | `null` | `0` | `(9999 * 1) // 10000 = 0.9999 -> 0` | **`0`** | **`9.999`** | `1 bps` di bawah Rp10.000 menghasilkan diskon `Rp0` |
| 7 | `10.000` | `PERCENT` | `1` (`0,01%`) | `null` | `0` | `(10000 * 1) // 10000 = 1` | **`1`** | **`9.999`** | Nilai batas minimum menghasilkan diskon `Rp1` |
| 8 | `15.500` | `PERCENT` | `70` (`0,70%`) | `null` | `0` | `(15500 * 70) // 10000 = 108.5 -> 108` | **`108`** | **`15.392`** | Presisi fraksi persen (`0,70%`) via integer `bps` |
| 9 | `75.000` | `PERCENT` | `10.000` (`100%`) | `null` | `50.000` | `(75000 * 10000) // 10000 = 75000` | **`75.000`** | **`0`** | Diskon penuh `100%` tanpa cap -> `total = 0` |
| 10 | `75.000` | `PERCENT` | `10.000` (`100%`) | `20.000` | `50.000` | `75000`, kena cap `20000` | **`20.000`** | **`55.000`** | Diskon `100%` dengan cap `Rp20.000` |
| 11 | `20.000` | `PERCENT` | `1.250` (`12,50%`) | `50.000` | `20.000` | `(20000 * 1250) // 10000 = 2500` | **`2.500`** | **`17.500`** | Tepat di batas `subtotal == min_spend` (lolos!) |
| 12 | `80.000` | `FIXED` | `15.000` | `null` | `50.000` | `min(15000, 80000)` | **`15.000`** | **`65.000`** | Potongan nominal tetap normal |
| 13 | `15.000` | `FIXED` | `15.000` | `null` | `15.000` | `min(15000, 15000)` | **`15.000`** | **`0`** | Tepat batas `FIXED value == subtotal == min_spend` |
| 14 | `12.000` | `FIXED` | `25.000` | `null` | `0` | `min(25000, 12000)` | **`12.000`** | **`0`** | `FIXED value > subtotal` dipangkas ke `subtotal` |
| 15 | `19.999` | `PERCENT` | `1.000` (`10%`) | `25.000` | `20.000` | Ditolak sebelum hitung (`19999 < 20000`) | **Ditolak** | **`422 PROMO_MIN_SPEND`** | `Rp1` di bawah `min_spend` ditolak |
