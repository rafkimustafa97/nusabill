# Frontend Pages, RBAC Navigation Flows, & BFF API Architecture (`docs/UI_FLOWS.md`)

Dokumen ini menjelaskan struktur halaman, matriks hak akses (RBAC), alur navigasi ke-3 role (`CUSTOMER`, `CS`, `ADMIN`), serta arsitektur pemanggilan API berbasis cookie `httpOnly` pada frontend Next.js NusaBill (Fase 12 / `ADR-017`).

---

## 1. Arsitektur Pemanggilan API & Penyimpanan Token (`httpOnly` Cookie BFF)

```mermaid
sequenceDiagram
    participant Browser as Browser / Playwright
    participant NextBFF as Next.js Route Handlers (/api/*)
    participant FastAPI as FastAPI Backend (:8000)

    Browser->>NextBFF: POST /api/session/login {email, password}
    NextBFF->>FastAPI: POST /auth/login -> {access_token, refresh_token}
    NextBFF->>FastAPI: GET /me (Bearer access_token) -> UserProfile
    NextBFF-->>Browser: 200 {user} + Set-Cookie: nusabill_access_token & nusabill_refresh_token (httpOnly, SameSite=Lax)

    Browser->>NextBFF: POST /api/backend/orders/{id}/pay (Cookie otomatis + Header Idempotency-Key)
    NextBFF->>FastAPI: POST /orders/{id}/pay (Authorization: Bearer access_token)
    alt Access Token Masih Berlaku
        FastAPI-->>NextBFF: 200 / 4xx {code, message, details} + X-Request-Id
        NextBFF-->>Browser: Meneruskan status, JSON/HTML, & X-Request-Id apa adanya
    else Access Token Kedaluwarsa (401) & Refresh Cookie Tersedia
        NextBFF->>FastAPI: POST /auth/refresh {refresh_token}
        FastAPI-->>NextBFF: 200 {access_token baru, refresh_token baru}
        NextBFF->>FastAPI: Ulangi request asli dengan access_token baru
        FastAPI-->>NextBFF: Response akhir
        NextBFF-->>Browser: Response akhir + Set-Cookie pasangan token baru (httpOnly)
    end
```

### Trade-Off Penyimpanan Token (`httpOnly` Cookie vs Memori React vs `localStorage`)
1. **Keamanan terhadap XSS:** Token JWT dan refresh token disimpan eksklusif di cookie `httpOnly` (`nusabill_access_token` dan `nusabill_refresh_token`), sehingga skrip JavaScript di sisi browser (`window.localStorage` / `document.cookie`) tidak pernah dapat membacanya.
2. **Kompatibilitas Penuh dengan Playwright `storageState` & Anti-Bentrok `ADR-006`:**
   - `context.storageState()` pada Playwright secara native menyimpan cookie `httpOnly` ke `.auth/<role>.json`.
   - Karena kedua cookie (`access_token` 15 menit & `refresh_token` 7 hari) tersimpan bersama, navigasi langsung `await page.goto('/admin/users')` atau reload halaman selama jendela 15 menit **tidak memicu rotasi `/auth/refresh` yang tidak perlu**. Ini mencegah jebakan *Refresh Token Reuse Detection* (`ADR-006`), di mana rotasi paksa pada setiap reload akan membuat file `storageState` basi pada test berikutnya.
3. **Jaringan Docker & Render Invoice HTML:**
   - Di dalam Docker Compose, Next.js BFF menghubungi FastAPI melalui `INTERNAL_API_URL=http://backend:8000` (sedangkan di Vercel melalui `NEXT_PUBLIC_API_URL`).
   - Endpoint `GET /orders/{id}/invoice` yang mengembalikan HTML terautentikasi dapat dibuka langsung oleh browser/Playwright lewat `/api/backend/orders/{id}/invoice` (baik di tab baru maupun `iframe` pratinjau) karena BFF menyisipkan header `Authorization: Bearer` secara otomatis.

---

## 2. Daftar Halaman & Matriks RBAC URL x Role

**Aturan Penanganan Akses Tanpa Hak & Redirect Pasca-Login (`SPEC.md` Bagian 2, Fase 12, & `LSN-005`):**
- **Anonim (belum login):** Mengakses halaman terproteksi secara langsung akan diarahkan ke `/login?next=<path>`.
- **Logout Eksplisit:** Mengklik tombol `Logout` mencabut refresh token, menghapus cookie `httpOnly`, dan selalu mengarahkan bersih ke `/login` (tanpa membawa `?next=<path>` milik role sebelumnya).
- **Resolusi `?next=` Saat Login (`resolvePostLoginTarget`):** Parameter `?next=<path>` pada `/login` hanya dipakai apabila path tersebut valid secara internal dan **diizinkan** bagi role yang baru login; bila `?next=` menunjuk ke halaman milik role lain (mis. sisa URL `/cs/customers` saat login sebagai `CUSTOMER`), aplikasi otomatis mengarahkan ke beranda default role (`/catalog`).
- **Sudah login tetapi membuka URL role lain:** Aplikasi **TIDAK melakukan redirect diam-diam**; URL tetap dipertahankan dan aplikasi merender komponen halaman **`403 FORBIDDEN` eksplisit** (`data-testid="forbidden-page-view"`).

| URL Halaman | Anonim | `CUSTOMER` | `CS` | `ADMIN` | Fungsi Utama |
| --- | :---: | :---: | :---: | :---: | --- |
| `/` | Redirect `/login` | Redirect `/catalog` | Redirect `/cs/customers` | Redirect `/admin/products` | Pintu masuk sesuai sesi aktif |
| `/login` | **200 Form** | Redirect beranda | Redirect beranda | Redirect beranda | Login email + password |
| `/register` | **200 Form** | **200 Form** | **200 Form** | **200 Form** | Registrasi akun `CUSTOMER` baru |
| `/catalog` | Redirect `/login` | **Diizinkan** | **Halaman 403** | **Halaman 403** | Katalog produk, filter/sort/paginasi, & keranjang order |
| `/catalog/[id]` | Redirect `/login` | **Diizinkan** | **Halaman 403** | **Halaman 403** | Detail produk & buat order (`DRAFT` / `PENDING_PAYMENT`) |
| `/orders` | Redirect `/login` | **Diizinkan** | **Halaman 403** | **Halaman 403** | Daftar order milik customer aktif |
| `/orders/[id]` | Redirect `/login` | **Diizinkan** *(milik sendiri; `404` milik orang lain sesuai `BR-07`)* | **Diizinkan** *(semua order)* | **Diizinkan** *(semua order)* | Detail order, promo, bayar wallet, cancel, invoice HTML, fulfillment staf, & ajukan refund |
| `/wallet` | Redirect `/login` | **Diizinkan** | **Halaman 403** | **Halaman 403** | Saldo wallet, top-up instan, & mutasi `wallet_ledger` |
| `/refunds` | Redirect `/login` | **Diizinkan** | **Halaman 403** | **Halaman 403** | Daftar pengajuan refund milik customer |
| `/cs/customers` | Redirect `/login` | **Halaman 403** | **Diizinkan** | **Diizinkan** | Pencarian direktori customer (`GET /customers`) |
| `/cs/orders` | Redirect `/login` | **Halaman 403** | **Diizinkan** | **Diizinkan** | Buat order atas nama customer, daftar semua order, transisi `PROCESSING`/`COMPLETED`, & ajukan refund CS |
| `/cs/refunds` | Redirect `/login` | **Halaman 403** | **Diizinkan** *(approve `<= Rp500rb`)* | **Diizinkan** *(approve tanpa batas)* | Antrian refund & keputusan `Approve` / `Reject` |
| `/admin/products` | Redirect `/login` | **Halaman 403** | **Halaman 403** | **Diizinkan** | CRUD produk & soft delete (`active=false`) |
| `/admin/promos` | Redirect `/login` | **Halaman 403** | **Halaman 403** | **Diizinkan** | CRUD promo (`bps` / Rupiah) & soft delete |
| `/admin/users` | Redirect `/login` | **Halaman 403** | **Halaman 403** | **Diizinkan** | Daftar user & ubah `role`/`status` |
| `/admin/audit-logs` | Redirect `/login` | **Halaman 403** | **Halaman 403** | **Diizinkan** | Pembaca jejak audit *read-only* + inspeksi JSON |

---

## 3. Alur Navigasi Utama per Role

### A. Alur `CUSTOMER` (End-to-End Pembelian, Invoice, & Refund)
1. **Login / Register:** Masuk lewat `/login` -> otomatis diarahkan ke `/catalog` (menu navbar: `Katalog`, `Order Saya`, `Wallet`, `Refund Saya`).
2. **Top-Up Saldo:** Buka `/wallet` -> masukkan nominal (Rp10.000..Rp10.000.000) -> klik `Top-Up Sekarang` -> saldo dan baris `TOPUP` pada tabel `wallet_ledger` bertambah.
3. **Pilih Paket & Buat Order:** Di `/catalog` (atau `/catalog/[id]`), filter produk, klik `Beli` (atau tambah beberapa SKU ke keranjang lalu `Buat Order dari Keranjang`) -> diarahkan ke `/orders/[id]`.
4. **Pasang Promo & Bayar:** Di `/orders/[id]`, masukkan kode promo (`HEMAT10`) -> klik `Pakai Promo` -> klik `Bayar dengan Wallet` -> status menjadi `PAID`, panel **Faktur / Invoice Resmi** muncul (`Lihat Invoice di Halaman` / `Buka Invoice`).
5. **Ajukan Refund:** Pada order `PAID` atau `COMPLETED` (`<= 7 hari`), isi alasan di panel refund -> klik `Kirim Pengajuan Refund` -> pantau statusnya di `/refunds`.

### B. Alur `CS` (On-Behalf Order, Fulfillment, & Approval Refund `<= Rp500.000`)
1. **Login CS:** Masuk lewat `/login` -> diarahkan ke `/cs/customers` (menu navbar: `Cari Customer`, `Kelola Order`, `Approval Refund`).
2. **Cari Customer & Buat Order:** Di `/cs/customers`, cari email pelanggan -> klik `Buat Order` -> otomatis membuka `/cs/orders?customer_id=<uuid>` dengan UUID terisi -> pilih produk & klik `Buat Order untuk Customer`.
3. **Majukan Fulfillment:** Di tabel `/cs/orders` (atau `/orders/[id]`), klik `PROCESSING` lalu `COMPLETED` pada order yang sudah `PAID`.
4. **Keputusan Refund:** Buka `/cs/refunds` -> isi alasan keputusan -> klik `Approve` (berhasil untuk `<= Rp500.000`; ditolak `403 REFUND_LIMIT_EXCEEDED` bila `> Rp500.000`, atau `403 FORBIDDEN` bila CS tersebut adalah pengaju refund yang sama sesuai `BR-23`) atau `Reject` (alasan wajib).

### C. Alur `ADMIN` (Katalog, Promo, User, Audit Log, & Eskalasi Refund `> Rp500.000`)
1. **Login Admin:** Masuk lewat `/login` -> diarahkan ke `/admin/products` (menu navbar menampilkan 4 menu Admin + 3 menu operasional CS).
2. **Kelola Produk & Promo:** Tambah/ubah/nonaktifkan produk di `/admin/products` dan kode promo di `/admin/promos`.
3. **Eskalasi Refund Besar:** Buka `/cs/refunds` untuk meng-approve refund dengan nominal `> Rp500.000`.
4. **Kelola User & Verifikasi Forensik:** Ubah role/status akun di `/admin/users`, lalu verifikasi seluruh aksi tercatat secara immutable (lengkap dengan JSON `before_payload` dan `after_payload`) di `/admin/audit-logs`.
