# Inventaris Halaman UI & `data-testid` (UI_INVENTORY) — NusaBill (Tahap A)

Dokumen ini memetakan seluruh rute halaman Next.js 15 App Router (`frontend/src/app/`), komponen layout bersama (`frontend/src/components/`), role yang diizinkan, elemen interaktif utama, serta atribut `data-testid` aktual yang mengikuti pola `<area>-<elemen>-<aksi>` (`AGENTS.md` & `ADR-017`).

---

## 1. Arsitektur Sesi & State UI Global

- **BFF Cookie Proxy (`frontend/src/app/api/auth/*`):** Browser tidak menyimpan JWT di `localStorage`; sesi dijaga oleh cookie `httpOnly` (`nusabill_access` & `nusabill_refresh`) yang diteruskan ke FastAPI oleh route handler `/api/proxy/[...path]`.
- **Komponen Proteksi Role (`RoleGuard` — `frontend/src/components/RoleGuard.tsx`):**
  - Saat sesi dimuat: menampilkan indikator loading (`data-testid="auth-guard-loading"`).
  - Saat belum login: redirect ke `/login?next=<pathname>`.
  - Saat sudah login tetapi role tidak diizinkan: menampilkan halaman **403 Akses Ditolak** eksplisit (`data-testid="auth-forbidden-state"`) dengan tombol kembali ke beranda role (`data-testid="auth-forbidden-home-link"`).

### Navigasi Global (`Navbar` — `frontend/src/components/Navbar.tsx`)
| Elemen UI | `data-testid` | Visibilitas Role |
|---|---|---|
| Link brand / logo NusaBill | `nav-brand-link` | Semua |
| Link Katalog (`/catalog`) | `nav-catalog-link` | `CUSTOMER`, `CS`, `ADMIN` |
| Link Wallet (`/wallet`) | `nav-wallet-link` | Khusus `CUSTOMER` |
| Link Pesanan Saya (`/orders`) | `nav-orders-link` | Khusus `CUSTOMER` |
| Link Refund Saya (`/refunds`) | `nav-refunds-link` | Khusus `CUSTOMER` |
| Link Pelanggan CS (`/cs/customers`) | `nav-cs-customers-link` | `CS`, `ADMIN` |
| Link Antrean Order CS (`/cs/orders`) | `nav-cs-orders-link` | `CS`, `ADMIN` |
| Link Approval Refund CS (`/cs/refunds`) | `nav-cs-refunds-link` | `CS`, `ADMIN` |
| Link Admin Produk (`/admin/products`) | `nav-admin-products-link` | Khusus `ADMIN` |
| Link Admin Promo (`/admin/promos`) | `nav-admin-promos-link` | Khusus `ADMIN` |
| Link Admin Pengguna (`/admin/users`) | `nav-admin-users-link` | Khusus `ADMIN` |
| Link Admin Audit Log (`/admin/audit-logs`) | `nav-admin-audit-link` | Khusus `ADMIN` |
| Badge identitas & role aktif | `nav-user-badge` | Semua terautentikasi |
| Tombol Logout | `nav-logout-button` | Semua terautentikasi |
| Link Login / Register (saat tamu) | `nav-login-link`, `nav-register-link` | Anonim |

---

## 2. Inventaris Halaman (`16` File `page.tsx` = `1` Router Akar + `15` Halaman Fitur)

### 2.1 Area Publik & Autentikasi

| # | URL Path | Role Diizinkan | Elemen & `data-testid` Utama |
|---:|---|---|---|
| 0 | `/` | Semua (Router) | Mengarahkan otomatis ke `/login` (anonim), `/catalog` (`CUSTOMER`), `/cs/orders` (`CS`), atau `/admin/products` (`ADMIN`). |
| 1 | `/login` | Anonim (terautentikasi di-redirect) | Form `auth-login-form`, input `auth-email-input`, input `auth-password-input`, tombol `auth-login-submit`, alert error `auth-login-error`, link daftar `auth-goto-register-link`. |
| 2 | `/register` | Anonim (terautentikasi di-redirect) | Form `auth-register-form`, input `auth-fullname-input`, input `auth-email-input`, input `auth-password-input`, tombol `auth-register-submit`, alert error `auth-register-error`, link login `auth-goto-login-link`. |

### 2.2 Area Katalog & Portal Pelanggan (`CUSTOMER`)

| # | URL Path | Role Diizinkan | Elemen & `data-testid` Utama |
|---:|---|---|---|
| 3 | `/catalog` | `CUSTOMER`, `CS`, `ADMIN` *(aksi beli khusus `CUSTOMER`)* | Input cari `catalog-search-input`, filter kategori `catalog-category-select`, tombol filter `catalog-filter-submit`, kartu produk `catalog-product-card-<sku>`, link detail `catalog-detail-link-<sku>`, input qty `catalog-qty-input-<sku>`, tombol tambah ke draf keranjang `catalog-add-button-<sku>`, panel keranjang checkout `catalog-cart-panel`, input catatan `catalog-notes-input`, tombol buat order draf `catalog-create-order-button`, state kosong `catalog-empty-state`, error `catalog-error-alert`. |
| 4 | `/catalog/[id]` | `CUSTOMER`, `CS`, `ADMIN` | Kontainer detail `product-detail-card`, harga `product-detail-price`, badge kategori/status `product-detail-status`, input kuantitas `product-detail-qty-input` (`CUSTOMER`), tombol beli langsung (buat order `DRAFT`) `product-detail-buy-button` (`CUSTOMER`), tombol kembali `product-detail-back-link`. |
| 5 | `/wallet` | Khusus `CUSTOMER` (`CS`/`ADMIN` -> `403`) | Nilai saldo `wallet-balance-value`, form top-up `wallet-topup-form`, input nominal `wallet-topup-amount-input`, tombol preset cepat `wallet-preset-<nominal>-button`, tombol kirim `wallet-topup-submit`, pesan sukses/error `wallet-topup-feedback` / `wallet-error-alert`, tabel mutasi ledger `wallet-ledger-table`, baris ledger `wallet-ledger-row-<id>`, state kosong `wallet-ledger-empty`. |
| 6 | `/orders` | Khusus `CUSTOMER` (`CS`/`ADMIN` -> `403`) | Filter status `orders-status-filter`, tabel daftar pesanan `orders-list-table`, baris pesanan `orders-row-<id>`, badge status `orders-status-badge-<id>`, link buka detail `orders-detail-link-<id>`, tombol navigasi halaman `orders-prev-page` / `orders-next-page`, state kosong `orders-empty-state`. |
| 7 | `/orders/[id]` | `CUSTOMER` (pemilik), `CS`, `ADMIN` | Header status `order-detail-status`, ringkasan angka (`order-subtotal-value`, `order-discount-value`, `order-total-value`), tabel item `order-items-table`:<br>• **Saat `DRAFT`:** input kode promo `order-promo-input`, tombol pasang `order-apply-promo-button`, tombol lepas promo `order-remove-promo-button`, tombol ajukan bayar `order-submit-button`, tombol batalkan `order-cancel-button`.<br>• **Saat `PENDING_PAYMENT`:** tombol bayar dengan Wallet `order-pay-button` (mengirim `Idempotency-Key` UUID), tombol batalkan `order-cancel-button`.<br>• **Saat `PAID` / `PROCESSING` / `COMPLETED`:** link/tombol lihat invoice HTML `order-invoice-link` (membuka `/api/proxy/orders/<id>/invoice`), form ajukan refund (`PAID`/`COMPLETED`, `total > 0`, belum ada refund) dengan input alasan `order-refund-reason-input` & tombol `order-refund-submit`.<br>• **Kontrol khusus `CS`/`ADMIN`:** tombol majukan status `order-advance-processing-button` (`PAID -> PROCESSING`) dan `order-advance-completed-button` (`PROCESSING -> COMPLETED`).<br>• Feedback error API: `order-action-error`. |
| 8 | `/refunds` | Khusus `CUSTOMER` (`CS`/`ADMIN` -> `403`) | Filter status `refunds-status-filter`, tabel daftar refund `refunds-list-table`, baris refund `refunds-row-<id>`, badge status `refunds-status-badge-<id>`, link order terkait `refunds-order-link-<id>`, state kosong `refunds-empty-state`. |

### 2.3 Area Operasional Staf (`CS` & `ADMIN`)

| # | URL Path | Role Diizinkan | Elemen & `data-testid` Utama |
|---:|---|---|---|
| 9 | `/cs/customers` | `CS`, `ADMIN` (`CUSTOMER` -> `403`) | Input pencarian pelanggan `cs-customer-search-input`, tombol cari `cs-customer-search-submit`, tabel pelanggan `cs-customers-table`, tombol pilih pelanggan untuk buat order `cs-select-customer-button-<id>`, panel form buat order atas nama pelanggan `cs-create-order-form`, pemilih produk `cs-order-product-select`, input qty `cs-order-qty-input`, tombol tambah baris `cs-order-add-item-button`, tombol simpan order draf `cs-order-submit-button`. |
| 10 | `/cs/orders` | `CS`, `ADMIN` (`CUSTOMER` -> `403`) | Filter status `cs-orders-status-filter`, tabel seluruh order lintas pelanggan `cs-orders-table`, baris `cs-orders-row-<id>`, link kelola detail `cs-orders-detail-link-<id>`, kontrol paginasi `cs-orders-prev-page` / `cs-orders-next-page`. |
| 11 | `/cs/refunds` | `CS`, `ADMIN` (`CUSTOMER` -> `403`) | Filter status `cs-refunds-status-filter`, tabel antrean refund `cs-refunds-table`, baris `cs-refunds-row-<id>`, tombol setujui `cs-refund-approve-button-<id>`, input alasan tolak `cs-refund-reject-reason-<id>`, tombol tolak `cs-refund-reject-button-<id>`, indikator batas plafon/SoD & alert error `cs-refund-action-error`. |

### 2.4 Area Administrasi Sistem (`ADMIN` Saja)

| # | URL Path | Role Diizinkan | Elemen & `data-testid` Utama |
|---:|---|---|---|
| 12 | `/admin/products` | Khusus `ADMIN` (`CUSTOMER`/`CS` -> `403`) | Form tambah/edit produk `admin-product-form` (`admin-product-sku-input`, `admin-product-name-input`, `admin-product-category-select`, `admin-product-price-input`, `admin-product-validity-input`, `admin-product-desc-input`, `admin-product-submit-button`), filter kategori/aktif `admin-product-filter-*`, tabel produk `admin-products-table`, tombol edit `admin-product-edit-button-<id>`, tombol nonaktifkan (soft-delete) `admin-product-deactivate-button-<id>`. |
| 13 | `/admin/promos` | Khusus `ADMIN` (`CUSTOMER`/`CS` -> `403`) | Form tambah/edit promo `admin-promo-form` (`admin-promo-code-input`, `admin-promo-type-select`, `admin-promo-value-input`, `admin-promo-minsubtotal-input`, `admin-promo-maxdiscount-input`, `admin-promo-maxuses-input`, `admin-promo-validfrom-input`, `admin-promo-validuntil-input`, `admin-promo-submit-button`), tabel promo `admin-promos-table`, tombol edit `admin-promo-edit-button-<id>`, tombol nonaktifkan `admin-promo-deactivate-button-<id>`. |
| 14 | `/admin/users` | Khusus `ADMIN` (`CUSTOMER`/`CS` -> `403`) | Filter role `admin-users-role-filter` & pencarian `admin-users-search-input`, tabel pengguna `admin-users-table`, pemilih ubah role `admin-user-role-select-<id>`, tombol simpan role `admin-user-save-role-<id>`, tombol toggle aktif/nonaktif `admin-user-toggle-active-<id>`, alert error `admin-users-error-alert` (termasuk pesan anti-self-lockout). |
| 15 | `/admin/audit-logs` | Khusus `ADMIN` (`CUSTOMER`/`CS` -> `403`) | Input filter `action` `admin-audit-action-input`, filter `entity_type` `admin-audit-entity-input`, tombol terapkan filter `admin-audit-filter-submit`, tabel log append-only `admin-audit-table`, baris log `admin-audit-row-<id>`, tampilan JSON metadata `admin-audit-metadata-<id>`, paginasi `admin-audit-prev-page` / `admin-audit-next-page`. |
