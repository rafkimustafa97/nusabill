# Product Catalog Rules (`docs/CATALOG_RULES.md`)

Dokumen ini mendefinisikan aturan bisnis, visibilitas RBAC, filter/sorting deterministik, paginasi, audit log, dan daftar 30 produk seed untuk modul katalog NusaBill (Fase 3 / `ADR-007`).

---

## 1. Kontrak Endpoint Katalog

| Method & Path | Role yang Diizinkan | Perilaku & Visibilitas | Kode Sukses | Kode Error (`code`: HTTP) |
| --- | --- | --- | --- | --- |
| `GET /products` | `CUSTOMER`, `CS`, `ADMIN` | List produk berpaginasi. `CUSTOMER` & `CS` **hanya** melihat `active = true`; `ADMIN` melihat semua (`active = true` dan `false`). | `200 OK` | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403` akun `SUSPENDED`), `VALIDATION_ERROR` (`422` parameter query tidak valid) |
| `GET /products/{id}` | `CUSTOMER`, `CS`, `ADMIN` | Detail satu produk. Jika produk `active = false`, `CUSTOMER` & `CS` menerima `404 NOT_FOUND`, sedangkan `ADMIN` menerima `200 OK`. | `200 OK` | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403` akun `SUSPENDED`), `NOT_FOUND` (`404`), `VALIDATION_ERROR` (`422` UUID tidak valid) |
| `POST /admin/products` | `ADMIN` | Membuat produk baru (SKU dinormalisasi uppercase) + mencatat `PRODUCT_CREATE` di `audit_logs` (`BR-10`). | `201 Created` | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403` untuk `CUSTOMER`/`CS`), `VALIDATION_ERROR` (`422`), `CONFLICT` (`409` SKU sudah ada) |
| `PUT /admin/products/{id}` | `ADMIN` | Memperbarui seluruh field produk (termasuk re-aktivasi `active = true`) + mencatat `PRODUCT_UPDATE` (`before_payload` & `after_payload`) di `audit_logs`. | `200 OK` | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403`), `NOT_FOUND` (`404`), `VALIDATION_ERROR` (`422`), `CONFLICT` (`409` SKU bentrok produk lain) |
| `DELETE /admin/products/{id}` | `ADMIN` | **Soft delete**: mengatur `active = false` secara idempotent, mengembalikan `ProductResponse` terbaru, dan mencatat `PRODUCT_DELETE` di `audit_logs`. | `200 OK` | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403`), `NOT_FOUND` (`404`), `VALIDATION_ERROR` (`422` UUID tidak valid) |

---

## 2. Parameter Query, Filter, Sorting Deterministik, & Paginasi (`GET /products`)

### Parameter Query
- `q` *(opsional, maks 150 karakter)*: Pencarian substring *case-insensitive* pada `name` **atau** `sku`. Karakter wildcard SQL (`\`, `%`, `_`) di-escape otomatis sehingga `q=DATA_10` atau `q=100%` dicari secara literal. String kosong/spasi diabaikan.
- `category` *(opsional)*: `DATA` | `PULSA` | `VOUCHER`. Nilai lain ditolak `422 VALIDATION_ERROR`.
- `min_price`, `max_price` *(opsional, integer rupiah)*:
  - `min_price < 0` atau `max_price < 0` -> `422 VALIDATION_ERROR`.
  - `min_price > max_price` -> `422 VALIDATION_ERROR`.
- `sort` *(opsional, default `name`)*:
  - `name` -> `ORDER BY lower(name) ASC, sku ASC`
  - `price_asc` -> `ORDER BY price ASC, sku ASC`
  - `price_desc` -> `ORDER BY price DESC, sku ASC`
  *(Selalu memiliki tie-breaker `sku ASC` agar urutan baris berharga sama 100% deterministik lintas halaman).*
- `page` *(default `1`)*: Wajib `>= 1`. Nilai `< 1` -> `422 VALIDATION_ERROR`.
- `page_size` *(default `20`)*: Wajib `1..100` (`docs/SPEC.md` Bagian 1). Nilai `< 1` atau `> 100` -> `422 VALIDATION_ERROR`.

### Format Response Paginasi
```json
{
  "items": [
    {
      "id": "uuid",
      "sku": "DATA-HARIAN-1GB",
      "name": "Paket Data Harian 1GB",
      "description": "Kuota internet 1GB berlaku 24 jam semua jaringan.",
      "category": "DATA",
      "price": 8000,
      "validity_days": 1,
      "active": true,
      "created_at": "2026-12-09T03:00:00Z",
      "updated_at": "2026-12-09T03:00:00Z"
    }
  ],
  "page": 1,
  "page_size": 20,
  "total": 30,
  "total_pages": 2
}
```
- Jika hasil filter kosong (`total = 0`): `items = []` dan `total_pages = 0`.
- Jika `page > total_pages` (selama `page >= 1`): `200 OK` dengan `items = []` dan nilai `total` / `total_pages` sebenarnya.

---

## 3. Aturan Validasi Produk (`POST` & `PUT /admin/products`)

- `sku`: Dinormalisasi `strip().upper()`, wajib cocok regex `^[A-Z0-9_-]{2,64}$` (aman dipakai langsung pada `data-testid="catalog-row-<sku>"`). Unik di seluruh tabel `products` (`409 CONFLICT` bila duplikat).
- `name`: `1..150` karakter setelah `strip()`, tidak boleh hanya spasi.
- `category`: `DATA`, `PULSA`, atau `VOUCHER`.
- `price`: Integer rupiah `> 0` (`price <= 0` ditolak `422 VALIDATION_ERROR`).
- `validity_days`: Integer hari `1..3650` (`<= 0` ditolak `422 VALIDATION_ERROR`).
- `active`: Boolean (`default: true`).
- `extra="forbid"`: Field tak dikenal pada body JSON langsung ditolak `422 VALIDATION_ERROR`.

---

## 4. Katalog Seed Awal (30 Produk Realistis — `scripts/seed.py`)

`scripts/seed.py` memanggil `seed_catalog_products()` di `app/services/seed_service.py` secara **idempotent** (upsert berdasarkan `sku`):

| Kategori | Jumlah | Rentang Harga (Rp) | Contoh SKU |
| --- | --- | --- | --- |
| `DATA` | 10 produk | `8.000` – `210.000` | `DATA-HARIAN-1GB`, `DATA-MINGGUAN-5GB`, `DATA-BULANAN-25GB`, `DATA-ROAMING-ASIA-5GB` |
| `PULSA` | 10 produk | `6.500` – `200.000` | `PULSA-REG-5K`, `PULSA-REG-25K`, `PULSA-REG-50K`, `PULSA-REG-100K`, `PULSA-REG-200K` |
| `VOUCHER` | 10 produk | `21.500` – `500.000` | `VOUCHER-PLN-20K`, `VOUCHER-GAME-25K`, `VOUCHER-STREAM-30D`, `VOUCHER-BELANJA-500K` |

*(Catatan QA: terdapat produk lintas kategori dengan harga persis sama — misal `DATA-MINGGUAN-5GB`, `PULSA-REG-25K`, dan `VOUCHER-GAME-25K` semuanya `Rp25.000` — sengaja disediakan untuk menguji determinisme tie-breaker `sku ASC` pada `sort=price_asc` dan `sort=price_desc`).*
