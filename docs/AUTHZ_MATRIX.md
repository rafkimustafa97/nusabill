# Matriks Otorisasi & Kontrol Akses (AUTHZ_MATRIX) — NusaBill (Tahap A)

Dokumen ini memetakan perilaku otentikasi dan otorisasi aktual pada seluruh **49 endpoint FastAPI** serta **15 halaman UI Next.js** untuk setiap kombinasi identitas pemanggil:
- **`Anonim`**: Tanpa header `Authorization: Bearer <token>` (atau tanpa cookie sesi `nusabill_access` di UI).
- **`CUSTOMER (Milik Sendiri)`**: Role `CUSTOMER` mengakses resource miliknya sendiri.
- **`CUSTOMER (Milik Orang Lain)`**: Role `CUSTOMER` mencoba mengakses/memodifikasi resource milik `CUSTOMER` lain (anti-IDOR / `BR-07`).
- **`CS`**: Role `CS` (Customer Service).
- **`ADMIN`**: Role `ADMIN`.

> **Catatan Dokumentasi:** Dokumen ini mendeskripsikan kontrak sistem aktual tanpa merancang skenario uji. Semua respons error HTTP `401`, `403`, dan `404` dari backend mengikuti amplop standar `{code, message, details}`.

---

## 1. Aturan Global Autentikasi & Anti-IDOR

1. **Token Hilang / Rusak / Kedaluwarsa /Tipe Salah:** Semua endpoint terproteksi mengembalikan `401 UNAUTHORIZED` jika header `Authorization: Bearer <jwt>` tidak ada, signature tidak valid, `exp` lewat, atau memakai token bertipe `refresh` sebagai Bearer token.
2. **Akun Nonaktif (`active = false`):** Jika user pemilik JWT dinonaktifkan setelah login, semua endpoint terproteksi yang memvalidasi `get_current_user` menolak akses dengan `403 ACCOUNT_INACTIVE`.
3. **Pelanggaran Role (`RBAC`):** Jika user aktif mengakses endpoint di luar rolenya (mis. `CUSTOMER` ke `/admin/*` atau `CS` ke `/wallet/topup`), sistem mengembalikan `403 FORBIDDEN` (kecuali bila didahului batas khusus seperti `403 REFUND_LIMIT_EXCEEDED`).
4. **Anti-IDOR (`BR-07`):**
   - Akses **by-ID** (`GET/POST/DELETE /orders/{id}*`, `GET /refunds/{id}`) oleh `CUSTOMER` terhadap resource milik orang lain mengembalikan **`404 NOT_FOUND`** (identik dengan ID tidak ditemukan agar tidak membocorkan eksistensi UUID).
   - Filter **koleksi** (`GET /orders?customer_id=<other>`, `GET /refunds?customer_id=<other>`) atau `POST /orders` dengan `customer_id` eksplisit oleh `CUSTOMER` mengembalikan **`403 FORBIDDEN`**.
5. **Segregation of Duties (`BR-23`):** Pada `POST /refunds/{id}/approve` dan `POST /refunds/{id}/reject`, bila `current_user.id == refund.requested_by`, sistem menolak dengan **`403 FORBIDDEN`** meskipun role pemanggil adalah `CS` atau `ADMIN`.

---

## 2. Matriks Otorisasi Endpoint Backend (`49` Endpoint)

### 2.1 System & Authentication (`8` Endpoint)

| # | Method & Path | Anonim | CUSTOMER | CS | ADMIN | Catatan Kondisi |
|---:|---|---|---|---|---|---|
| 1 | `GET /health` | `200` (`503` bila DB mati) | `200` | `200` | `200` | Publik, tanpa autentikasi |
| 2 | `GET /version` | `200` | `200` | `200` | `200` | Publik (`app_name`, `version`, `app_env`) |
| 3 | `POST /auth/register` | `201` | `201` | `201` | `201` | Publik; selalu membuat akun ber-role `CUSTOMER` + `wallets` awal `Rp 0` |
| 4 | `POST /auth/login` | `200` (kredensial valid) | `200` | `200` | `200` | `401 INVALID_CREDENTIALS` bila salah; `403 ACCOUNT_INACTIVE` bila `active=false` |
| 5 | `POST /auth/refresh` | `200` (body `refresh_token` valid) | `200` | `200` | `200` | Validasi via body `refresh_token`; `401 UNAUTHORIZED` bila revoked/expired; `403 ACCOUNT_INACTIVE` bila user nonaktif |
| 6 | `POST /auth/logout` | `200` (idempoten atas body `refresh_token`) | `200` | `200` | `200` | Mencabut `refresh_token` bila ditemukan & belum dicabut; tetap `200` bila sudah dicabut/tidak dikenal |
| 7 | `POST /auth/change-password` | `401 UNAUTHORIZED` | `200` (diri sendiri) | `200` (diri sendiri) | `200` (diri sendiri) | Mengubah password pemilik JWT & mencabut seluruh `refresh_tokens` aktif user tersebut |
| 8 | `GET /me` | `401 UNAUTHORIZED` | `200` | `200` | `200` | Mengembalikan profil pemilik JWT |

### 2.2 Katalog Produk & Manajemen Promo (`10` Endpoint)

| # | Method & Path | Anonim | CUSTOMER | CS | ADMIN | Catatan Visibilitas |
|---:|---|---|---|---|---|---|
| 9 | `GET /products` | `401 UNAUTHORIZED` | `200` (hanya `active=true`) | `200` (hanya `active=true`) | `200` (semua produk; dukung `?active=`) | `CUSTOMER`/`CS` tidak pernah melihat produk `active=false` |
| 10 | `GET /products/{product_id}` | `401 UNAUTHORIZED` | `200` aktif / `404` nonaktif | `200` aktif / `404` nonaktif | `200` (aktif maupun nonaktif) | `404 NOT_FOUND` bila produk `active=false` bagi non-`ADMIN` |
| 11 | `POST /admin/products` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `201` | Khusus `ADMIN` |
| 12 | `PUT /admin/products/{product_id}` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (`404` bila UUID tidak ada) | Khusus `ADMIN` |
| 13 | `DELETE /admin/products/{product_id}` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (soft-delete `active=false`) | Khusus `ADMIN` |
| 14 | `GET /admin/promos` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` | Khusus `ADMIN` |
| 15 | `GET /admin/promos/{promo_id}` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (`404` bila tidak ada) | Khusus `ADMIN` |
| 16 | `POST /admin/promos` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `201` | Khusus `ADMIN` |
| 17 | `PUT /admin/promos/{promo_id}` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` | Khusus `ADMIN` |
| 18 | `DELETE /admin/promos/{promo_id}` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (soft-delete `active=false`) | Khusus `ADMIN` |

### 2.3 Wallet & Ledger (`3` Endpoint)

| # | Method & Path | Anonim | CUSTOMER (Sendiri) | CUSTOMER (Orang Lain) | CS | ADMIN | Catatan |
|---:|---|---|---|---|---|---|---|
| 19 | `GET /me/wallet` | `401` | `200` | N/A (terikat JWT) | `403 FORBIDDEN` | `403 FORBIDDEN` | Hanya `CUSTOMER` yang memiliki wallet (`BR-01`) |
| 20 | `GET /me/ledger` | `401` | `200` | N/A (terikat JWT) | `403 FORBIDDEN` | `403 FORBIDDEN` | Mutasi terurut kronologis terbalik |
| 21 | `POST /wallet/topup` | `401` | `200` | N/A (terikat JWT) | `403 FORBIDDEN` | `403 FORBIDDEN` | Batas `Rp 10.000..Rp 10.000.000`/tx, `Rp 20.000.000`/hari UTC (`BR-04`) |

### 2.4 Siklus Hidup Order & Webhook Pembayaran (`10` Endpoint)

| # | Method & Path | Anonim | CUSTOMER (Sendiri) | CUSTOMER (Orang Lain) | CS | ADMIN | Catatan Otorisasi |
|---:|---|---|---|---|---|---|---|
| 22 | `POST /orders` | `401` | `201` (tanpa `customer_id`) | `403 FORBIDDEN` (bila kirim `customer_id`) | `201` (wajib `customer_id` user `CUSTOMER` aktif) | `201` (wajib `customer_id` user `CUSTOMER` aktif) | `CS`/`ADMIN` tanpa `customer_id` -> `422`; target bukan `CUSTOMER` aktif -> `403`/`404` |
| 23 | `GET /orders` | `401` | `200` (hanya milik sendiri) | `403 FORBIDDEN` (bila `?customer_id=<other>`) | `200` (semua; boleh filter `?customer_id=`) | `200` (semua; boleh filter `?customer_id=`) | Isolasi koleksi `BR-07` |
| 24 | `GET /orders/{order_id}` | `401` | `200` | `404 NOT_FOUND` | `200` | `200` | Anti-IDOR `BR-07` (`404`, bukan `403`) |
| 25 | `POST /orders/{order_id}/submit` | `401` | `200` | `404 NOT_FOUND` | `200` | `200` | Transisi `DRAFT -> PENDING_PAYMENT` |
| 26 | `POST /orders/{order_id}/apply-promo` | `401` | `200` | `404 NOT_FOUND` | `200` | `200` | Hanya saat `DRAFT` |
| 27 | `DELETE /orders/{order_id}/promo` | `401` | `200` | `404 NOT_FOUND` | `200` | `200` | Hanya saat `DRAFT` |
| 28 | `POST /orders/{order_id}/pay` | `401` | `200` | `404 NOT_FOUND` | `200` (atas order customer) | `200` (atas order customer) | Wajib header `Idempotency-Key`; metode `WALLET` mendebit wallet pemilik order (`order.customer_id`) |
| 29 | `POST /orders/{order_id}/cancel` | `401` | `200` | `404 NOT_FOUND` | `200` | `200` | Hanya dari `DRAFT` atau `PENDING_PAYMENT` |
| 30 | `POST /orders/{order_id}/status` | `401` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (`PAID->PROCESSING`, `PROCESSING->COMPLETED`) | `200` (`PAID->PROCESSING`, `PROCESSING->COMPLETED`) | Pengecekan role `CS|ADMIN` berjalan sebelum lookup order |
| 31 | `POST /payments/callback` | `200` (HMAC valid) / `401 WEBHOOK_SIGNATURE_INVALID` | Tidak memakai JWT (wajib HMAC) | Tidak memakai JWT (wajib HMAC) | Tidak memakai JWT (wajib HMAC) | Tidak memakai JWT (wajib HMAC) | Otentikasi murni via `X-Webhook-Signature` HMAC-SHA256 atas raw request body |

### 2.5 Invoice & Refund (`6` Endpoint)

| # | Method & Path | Anonim | CUSTOMER (Sendiri) | CUSTOMER (Orang Lain) | CS | ADMIN | Catatan Otorisasi & Batas |
|---:|---|---|---|---|---|---|---|
| 32 | `GET /orders/{order_id}/invoice` | `401` | `200` (`text/html` bila sudah terbit; `404` bila belum bayar) | `404 NOT_FOUND` | `200` (`404` bila belum bayar) | `200` (`404` bila belum bayar) | Invoice terbit saat order mencapai `PAID` (`BR-18`) |
| 33 | `POST /orders/{order_id}/refund` | `401` | `201` (`requested_by = customer`) | `404 NOT_FOUND` | `201` (`requested_by = cs`) | `201` (`requested_by = admin`) | Hanya dari `PAID`/`COMPLETED`, `total > 0`, `<= 7 hari` sejak `paid_at` |
| 34 | `GET /refunds` | `401` | `200` (hanya milik sendiri) | `403 FORBIDDEN` (bila `?customer_id=<other>`) | `200` (semua) | `200` (semua) | Isolasi koleksi `BR-07` |
| 35 | `GET /refunds/{refund_id}` | `401` | `200` | `404 NOT_FOUND` | `200` | `200` | Anti-IDOR `BR-07` |
| 36 | `POST /refunds/{refund_id}/approve` | `401` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` bila `amount <= 500_000` & `decided_by != requested_by`; `403 REFUND_LIMIT_EXCEEDED` bila `> 500_000`; `403 FORBIDDEN` bila pembuat sendiri | `200` tanpa batas nominal bila `decided_by != requested_by`; `403 FORBIDDEN` bila pembuat sendiri | Kombinasi `BR-19` + `BR-23` |
| 37 | `POST /refunds/{refund_id}/reject` | `401` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (tanpa batas nominal, wajib `reason`, `decided_by != requested_by`; `403 FORBIDDEN` bila pembuat sendiri) | `200` (wajib `reason`, `decided_by != requested_by`; `403 FORBIDDEN` bila pembuat sendiri) | Penolakan refund tidak dibatasi plafon `Rp 500.000` bagi `CS` (`ADR-012`) |

### 2.6 Direktori Pelanggan, Manajemen User & Audit Log (`4` Endpoint)

| # | Method & Path | Anonim | CUSTOMER | CS | ADMIN | Catatan |
|---:|---|---|---|---|---|---|
| 38 | `GET /customers` | `401` | `403 FORBIDDEN` | `200` | `200` | Direktori user ber-role `CUSTOMER` untuk pembuatan/pencarian order oleh staf |
| 39 | `GET /admin/users` | `401` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` | Khusus `ADMIN` |
| 40 | `PATCH /admin/users/{user_id}` | `401` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` (`403 FORBIDDEN` bila menonaktifkan atau menurunkan role diri sendiri) | Perlindungan anti-self-lockout `ADMIN` (`ADR-013`) + pencabutan token bila user target dinonaktifkan |
| 41 | `GET /admin/audit-logs` | `401` | `403 FORBIDDEN` | `403 FORBIDDEN` | `200` | Khusus `ADMIN`; tabel append-only |

### 2.7 Test Hooks & Bug Injection (`8` Endpoint)

Seluruh endpoint `/test/*` **tidak memeriksa JWT**, melainkan diperiksa oleh dependency `verify_test_access`:
- Bila `APP_ENV in {"production", "demo"}` **ATAU** `TEST_SECRET` kosong **ATAU** header `X-Test-Secret` hilang/tidak cocok (`hmac.compare_digest`), server selalu mengembalikan **`404 NOT_FOUND`** (menyembunyikan keberadaan endpoint).

| # | Method & Path | Tanpa / Salah `X-Test-Secret` | `APP_ENV` = `production` / `demo` | `X-Test-Secret` Valid (`local` / `test` / `ci`) |
|---:|---|---|---|---|
| 42 | `POST /test/reset` | `404 NOT_FOUND` | `404 NOT_FOUND` | `200` |
| 43 | `POST /test/seed` | `404 NOT_FOUND` | `404 NOT_FOUND` | `200` |
| 44 | `POST /test/clock` | `404 NOT_FOUND` | `404 NOT_FOUND` | `200` |
| 45 | `POST /test/run-expiry` | `404 NOT_FOUND` | `404 NOT_FOUND` | `200` |
| 46 | `POST /test/payment-mode` | `404 NOT_FOUND` | `404 NOT_FOUND` | `200` |
| 47 | `GET /test/invariants` | `404 NOT_FOUND` | `404 NOT_FOUND` | `200` |
| 48 | `GET /test/bugs` | `404 NOT_FOUND` | `404 NOT_FOUND` | `200` |
| 49 | `POST /test/bugs` | `404 NOT_FOUND` | `404 NOT_FOUND` | `200` |

---

## 3. Matriks Kontrol Akses Halaman UI Next.js (`15` Rute)

Di sisi frontend (`RoleGuard` + `AuthProvider`), user yang belum login diarahkan ke `/login?next=<path>`, sedangkan user yang sudah login namun **tidak memiliki role yang diizinkan** ditampilkan komponen **Halaman `403 Akses Ditolak` eksplisit** (`data-testid="auth-forbidden-state"`, bukan redirect diam-diam, sesuai `ADR-017`).

| # | Path Halaman UI | Anonim | CUSTOMER | CS | ADMIN | Catatan Perilaku UI |
|---:|---|---|---|---|---|---|
| 1 | `/` | Redirect `/login` | Redirect `/catalog` | Redirect `/cs/orders` | Redirect `/admin/products` | Landing router berbasis role |
| 2 | `/login` | Render form login | Redirect ke beranda role | Redirect ke beranda role | Redirect ke beranda role | Sanitasi `?next=` via `resolvePostLoginTarget` (`LSN-005`) |
| 3 | `/register` | Render form registrasi | Redirect `/catalog` | Redirect `/cs/orders` | Redirect `/admin/products` | Registrasi mandiri khusus akun `CUSTOMER` |
| 4 | `/catalog` | Redirect `/login` | Render katalog + tombol keranjang/order | Render katalog (mode baca) | Render katalog (termasuk badge nonaktif) | Semua role terautentikasi boleh melihat katalog |
| 5 | `/catalog/[id]` | Redirect `/login` | Render detail aktif (`404` bila nonaktif) | Render detail aktif (`404` bila nonaktif) | Render detail aktif & nonaktif | Mengikuti visibilitas `GET /products/{id}` |
| 6 | `/wallet` | Redirect `/login` | Render saldo, top-up & mutasi ledger | **Halaman `403` Eksplisit** | **Halaman `403` Eksplisit** | Khusus `CUSTOMER` |
| 7 | `/orders` | Redirect `/login` | Render daftar order milik sendiri | **Halaman `403` Eksplisit** (gunakan `/cs/orders`) | **Halaman `403` Eksplisit** (gunakan `/cs/orders`) | Portal order mandiri `CUSTOMER` |
| 8 | `/orders/[id]` | Redirect `/login` | Render detail order sendiri (`404` bila milik orang lain) | Render detail + kontrol transisi status | Render detail + kontrol transisi status | Mendukung seluruh role; tombol aksi menyesuaikan role & status |
| 9 | `/refunds` | Redirect `/login` | Render daftar refund milik sendiri | **Halaman `403` Eksplisit** (gunakan `/cs/refunds`) | **Halaman `403` Eksplisit** (gunakan `/cs/refunds`) | Portal pantau refund `CUSTOMER` |
| 10 | `/cs/customers` | Redirect `/login` | **Halaman `403` Eksplisit** | Render direktori pelanggan & buat order | Render direktori pelanggan & buat order | Area operasional `CS` & `ADMIN` |
| 11 | `/cs/orders` | Redirect `/login` | **Halaman `403` Eksplisit** | Render antrean seluruh order | Render antrean seluruh order | Area operasional `CS` & `ADMIN` |
| 12 | `/cs/refunds` | Redirect `/login` | **Halaman `403` Eksplisit** | Render antrean approval refund (`<= Rp 500.000` approve, bebas reject) | Render antrean approval refund (tanpa batas nominal) | Menampilkan blokir/error bila `requested_by == user.id` |
| 13 | `/admin/products` | Redirect `/login` | **Halaman `403` Eksplisit** | **Halaman `403` Eksplisit** | Render CRUD produk | Khusus `ADMIN` |
| 14 | `/admin/promos` | Redirect `/login` | **Halaman `403` Eksplisit** | **Halaman `403` Eksplisit** | Render CRUD promo | Khusus `ADMIN` |
| 15 | `/admin/users` & `/admin/audit-logs` | Redirect `/login` | **Halaman `403` Eksplisit** | **Halaman `403` Eksplisit** | Render manajemen user / tabel audit log | Khusus `ADMIN` (2 rute terpisah di bawah `/admin/*`: `/admin/users` dan `/admin/audit-logs`, menjadikan total `16` page file termasuk `/`) |
