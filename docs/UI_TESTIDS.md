# UI `data-testid` Inventory (`docs/UI_TESTIDS.md`)

Dokumen ini adalah katalog lengkap atribut `data-testid` pada frontend Next.js NusaBill (Fase 12 / `ADR-017`) untuk penulisan Page Object Model **Playwright TypeScript** tanpa bergantung pada teks UI atau XPath yang rapuh.

Semua selector mengikuti pola konvensi: `<area>-<elemen>-<aksi / pengenal>`.

---

## 1. Komponen Global (Navbar, Toast, Error, Loading, Empty, Pagination, & 403)

### A. Navigasi & Ganti Password (`src/components/AppShell.tsx`)
| `data-testid` | Elemen | Keterangan |
| --- | --- | --- |
| `nav-header-bar` | `<header>` | Bar navigasi utama |
| `nav-brand-link` | `<a>` | Tautan logo `NusaBill` ke halaman beranda role aktif |
| `nav-user-role` | `<span>` | Badge role pengguna aktif (`CUSTOMER`, `CS`, `ADMIN`) |
| `nav-user-email` | `<span>` | Email pengguna aktif |
| `nav-change-password-open` | `<button>` | Membuka dialog ganti password |
| `nav-logout-button` | `<button>` | Mencabut sesi refresh token & menghapus cookie `httpOnly` |
| `nav-menu-list` | `<nav>` | Daftar tautan menu yang difilter sesuai role |
| `nav-catalog-link` | `<a>` | Menu `/catalog` (`CUSTOMER`) |
| `nav-orders-link` | `<a>` | Menu `/orders` (`CUSTOMER`) |
| `nav-wallet-link` | `<a>` | Menu `/wallet` (`CUSTOMER`) |
| `nav-refunds-link` | `<a>` | Menu `/refunds` (`CUSTOMER`) |
| `nav-cs-customers-link` | `<a>` | Menu `/cs/customers` (`CS`, `ADMIN`) |
| `nav-cs-orders-link` | `<a>` | Menu `/cs/orders` (`CS`, `ADMIN`) |
| `nav-cs-refunds-link` | `<a>` | Menu `/cs/refunds` (`CS`, `ADMIN`) |
| `nav-admin-products-link` | `<a>` | Menu `/admin/products` (`ADMIN`) |
| `nav-admin-promos-link` | `<a>` | Menu `/admin/promos` (`ADMIN`) |
| `nav-admin-users-link` | `<a>` | Menu `/admin/users` (`ADMIN`) |
| `nav-admin-audit-logs-link` | `<a>` | Menu `/admin/audit-logs` (`ADMIN`) |
| `password-modal-dialog` | `<div role="dialog">` | Modal Ganti Password |
| `password-current-input` | `<input type="password">` | Input password saat ini |
| `password-new-input` | `<input type="password">` | Input password baru |
| `password-cancel-button` | `<button>` | Menutup modal ganti password |
| `password-submit-button` | `<button type="submit">` | Mengirim `POST /auth/change-password` |

### B. Feedback, State Standar, & Halaman `403` (`src/components/Feedback.tsx`)
Nilai `<area>` sesuai halaman/form: `login`, `register`, `password`, `catalog`, `product`, `orders`, `order`, `wallet`, `refunds`, `cs-customers`, `cs-orders`, `cs-refunds`, `admin-products`, `admin-promos`, `admin-users`, `admin-audit`.

| Pola `data-testid` | Elemen | Keterangan |
| --- | --- | --- |
| `<area>-error-alert` | `<div role="alert">` | Kontainer pesan error dari API |
| `<area>-error-code` | `<span>` | Kode error API apa adanya (mis. `AUTH_LOCKED`, `PROMO_EXPIRED`, `REFUND_LIMIT_EXCEEDED`) |
| `<area>-error-message` | `<span>` | Pesan `message` dari API apa adanya |
| `<area>-error-request-id` | `<code>` | Nilai header `X-Request-Id` dari backend |
| `<area>-loading-state` | `<div role="status">` | Indikator loading eksplisit per area |
| `<area>-empty-state` | `<div>` | Indikator data kosong eksplisit per area |
| `<area>-pagination-bar` | `<div>` | Kontainer kontrol paginasi |
| `<area>-pagination-info` | `<span>` | Info halaman saat ini, total halaman, & total baris |
| `<area>-pagination-prev` | `<button>` | Tombol halaman sebelumnya |
| `<area>-pagination-next` | `<button>` | Tombol halaman berikutnya |
| `toast-banner-alert` | `<div role="status">` | Notifikasi sukses/informasi (tanpa animasi) |
| `toast-message-text` | `<span>` | Teks pesan di dalam toast |
| `toast-dismiss-button` | `<button>` | Tombol tutup toast |
| `forbidden-page-view` | `<section>` | Tampilan eksplisit HTTP `403 FORBIDDEN` saat role tidak berhak |
| `forbidden-code-text` | `<span>` | Teks kode `"FORBIDDEN"` |
| `forbidden-heading-text` | `<h1>` | Judul halaman 403 |
| `forbidden-message-text` | `<p>` | Penjelasan penolakan akses |
| `forbidden-current-role` | `<strong>` | Role akun yang sedang login |
| `forbidden-required-roles` | `<strong>` | Daftar role yang diizinkan membuka halaman tersebut |
| `forbidden-home-link` | `<a>` | Tautan kembali ke beranda role aktif |

---

## 2. Halaman Publik Auth (`/login` & `/register`)

| Halaman | `data-testid` | Keterangan |
| --- | --- | --- |
| `/login` | `login-card-panel`, `login-heading-text` | Kartu & judul halaman login |
| `/login` | `login-email-input` | Input email login |
| `/login` | `login-password-input` | Input password login |
| `/login` | `login-submit-button` | Tombol submit login |
| `/login` | `login-register-link` | Tautan menuju `/register` |
| `/register` | `register-card-panel`, `register-heading-text` | Kartu & judul halaman registrasi |
| `/register` | `register-fullname-input` | Input nama lengkap customer |
| `/register` | `register-email-input` | Input email customer baru |
| `/register` | `register-password-input` | Input password customer baru |
| `/register` | `register-submit-button` | Tombol daftar akun (`POST /auth/register`) |
| `/register` | `register-login-link` | Tautan kembali ke `/login` |

---

## 3. Halaman Customer

### A. Katalog (`/catalog` & `/catalog/[id]`)
| Halaman | `data-testid` | Keterangan |
| --- | --- | --- |
| `/catalog` | `catalog-heading-text`, `catalog-filter-form` | Judul & form filter katalog |
| `/catalog` | `catalog-search-input` | Input pencarian nama/SKU (`q`) |
| `/catalog` | `catalog-category-select` | Filter kategori (`DATA`, `PULSA`, `VOUCHER`) |
| `/catalog` | `catalog-min-price-input`, `catalog-max-price-input` | Input batas harga minimum & maksimum |
| `/catalog` | `catalog-sort-select` | Pilihan urutan (`name`, `price_asc`, `price_desc`) |
| `/catalog` | `catalog-filter-submit`, `catalog-filter-reset` | Tombol terapkan & reset filter |
| `/catalog` | `catalog-products-table` | Tabel daftar produk |
| `/catalog` | `catalog-row-<sku>` | Baris produk berdasarkan `SKU` (mis. `catalog-row-PULSA-REG-50K`) |
| `/catalog` | `catalog-detail-link-<sku>` | Link menuju `/catalog/<product_id>` |
| `/catalog` | `catalog-price-<sku>` | Harga produk (`data-amount` berisi integer Rupiah) |
| `/catalog` | `catalog-add-cart-<sku>` | Tambah produk ke keranjang multi-item |
| `/catalog` | `catalog-buy-now-<sku>` | Buat order instan 1 item & buka `/orders/<id>` |
| `/catalog` | `catalog-cart-panel`, `catalog-cart-clear` | Panel keranjang multi-item & tombol kosongkan |
| `/catalog` | `catalog-cart-item-<sku>`, `catalog-cart-qty-<sku>` | Item keranjang & input qty per SKU |
| `/catalog` | `catalog-cart-draft-checkbox` | Checkbox simpan order sebagai `DRAFT` |
| `/catalog` | `catalog-cart-checkout-button` | Submit `POST /orders` dari keranjang |
| `/catalog/[id]` | `product-back-link`, `product-detail-card` | Tautan kembali & kartu detail produk |
| `/catalog/[id]` | `product-category-badge`, `product-name-heading`, `product-sku-text` | Metadata produk |
| `/catalog/[id]` | `product-price-text`, `product-validity-text`, `product-description-text` | Harga (`data-amount`), masa aktif, & deskripsi |
| `/catalog/[id]` | `product-qty-input`, `product-subtotal-preview` | Input jumlah beli & pratinjau subtotal |
| `/catalog/[id]` | `product-draft-checkbox`, `product-order-submit` | Opsi `DRAFT` & tombol buat order |

### B. Order & Invoice (`/orders` & `/orders/[id]`)
| Halaman | `data-testid` | Keterangan |
| --- | --- | --- |
| `/orders` | `orders-heading-text`, `orders-new-link` | Judul & pintasan belanja baru |
| `/orders` | `orders-filter-form`, `orders-status-select` | Form filter & dropdown status order |
| `/orders` | `orders-date-from-input`, `orders-date-to-input` | Filter rentang tanggal UTC |
| `/orders` | `orders-filter-submit`, `orders-filter-reset` | Terapkan & reset filter order |
| `/orders` | `orders-list-table`, `orders-row-<order_id>` | Tabel & baris order per UUID |
| `/orders` | `orders-status-<order_id>`, `orders-total-<order_id>`, `orders-detail-link-<order_id>` | Status badge, total (`data-amount`), & link detail |
| `/orders/[id]` | `order-back-link`, `order-refresh-button`, `order-detail-card` | Navigasi kembali, refresh, & kartu utama |
| `/orders/[id]` | `order-id-heading`, `order-status-badge`, `order-owner-id` | UUID order, badge status, & pemilik (tampil bagi staf) |
| `/orders/[id]` | `order-expires-text`, `order-paid-text` | Timestamp kedaluwarsa & waktu lunas |
| `/orders/[id]` | `order-items-table`, `order-item-row-<item_id>` | Tabel rincian item order |
| `/orders/[id]` | `order-subtotal-amount`, `order-discount-amount`, `order-total-amount` | Ringkasan tagihan (`data-amount` integer Rupiah) |
| `/orders/[id]` | `order-unpaid-actions-panel` | Panel promo & pembayaran (saat `DRAFT`/`PENDING_PAYMENT`) |
| `/orders/[id]` | `order-promo-input`, `order-promo-apply`, `order-promo-remove` | Input, pasang, & lepas kode promo |
| `/orders/[id]` | `order-submit-button` | Submit `DRAFT -> PENDING_PAYMENT` |
| `/orders/[id]` | `order-pay-note-input`, `order-pay-button` | Catatan opsional & tombol bayar via wallet (`POST /orders/{id}/pay`) |
| `/orders/[id]` | `order-cancel-button` | Tombol batalkan order (`POST /orders/{id}/cancel`) |
| `/orders/[id]` | `order-invoice-panel`, `order-invoice-preview-toggle`, `order-invoice-open-link`, `order-invoice-iframe` | Panel invoice, toggle iframe pratinjau, & link tab baru |
| `/orders/[id]` *(HTML Invoice)* | `invoice-print-button`, `invoice-document-view`, `invoice-number-text`, `invoice-status-text`, `invoice-customer-name`, `invoice-customer-email`, `invoice-order-id`, `invoice-issued-at`, `invoice-paid-at`, `invoice-row-<sku>`, `invoice-subtotal-amount`, `invoice-discount-amount`, `invoice-total-amount` | Elemen di dalam HTML invoice resmi dari `GET /orders/{id}/invoice` |
| `/orders/[id]` | `order-fulfillment-panel`, `order-fulfillment-process-button`, `order-fulfillment-complete-button` | Tombol staf (`CS`/`ADMIN`) untuk transisi `PROCESSING` & `COMPLETED` |
| `/orders/[id]` | `order-refund-panel`, `order-refund-reason-input`, `order-refund-submit` | Form pengajuan refund pada order `PAID`/`COMPLETED` |

### C. Wallet & Refund Customer (`/wallet` & `/refunds`)
| Halaman | `data-testid` | Keterangan |
| --- | --- | --- |
| `/wallet` | `wallet-heading-text`, `wallet-balance-card`, `wallet-balance-amount` | Kartu saldo & nominal saldo (`data-amount`) |
| `/wallet` | `wallet-topup-card`, `wallet-preset-50000`, `wallet-preset-100000`, `wallet-preset-500000` | Kartu top-up & tombol nominal cepat |
| `/wallet` | `wallet-topup-amount-input`, `wallet-topup-submit` | Input nominal & tombol submit top-up |
| `/wallet` | `wallet-ledger-type-select`, `wallet-ledger-table` | Filter tipe mutasi & tabel buku besar |
| `/wallet` | `wallet-ledger-row-<entry_id>`, `wallet-ledger-type-<entry_id>`, `wallet-ledger-amount-<entry_id>` | Baris mutasi ledger |
| `/refunds` | `refunds-heading-text`, `refunds-status-select`, `refunds-list-table` | Judul, filter status refund, & tabel |
| `/refunds` | `refunds-row-<refund_id>`, `refunds-order-link-<refund_id>`, `refunds-status-<refund_id>`, `refunds-amount-<refund_id>` | Baris refund milik customer |

---

## 4. Halaman Operasional CS (`/cs/*` — Diizinkan untuk `CS` & `ADMIN`)

| Halaman | `data-testid` | Keterangan |
| --- | --- | --- |
| `/cs/customers` | `cs-customers-heading-text`, `cs-customers-filter-form` | Judul & form pencarian customer |
| `/cs/customers` | `cs-customers-search-input`, `cs-customers-status-select` | Input cari nama/email & filter status |
| `/cs/customers` | `cs-customers-filter-submit`, `cs-customers-filter-reset` | Tombol cari & reset |
| `/cs/customers` | `cs-customers-table`, `cs-customers-row-<user_id>` | Tabel & baris direktori customer |
| `/cs/customers` | `cs-customers-email-<user_id>`, `cs-customers-status-<user_id>` | Email & status customer |
| `/cs/customers` | `cs-customers-create-order-<user_id>`, `cs-customers-view-orders-<user_id>` | Pintasan buat/lihat order customer di `/cs/orders` |
| `/cs/orders` | `cs-orders-heading-text`, `cs-orders-create-panel`, `cs-orders-create-form` | Panel pembuatan order atas nama customer |
| `/cs/orders` | `cs-orders-customer-select`, `cs-orders-customer-id-input` | Pemilih cepat & input UUID `customer_id` |
| `/cs/orders` | `cs-orders-product-select`, `cs-orders-qty-input`, `cs-orders-draft-checkbox`, `cs-orders-create-submit` | Input produk, qty, opsi `DRAFT`, & tombol buat order |
| `/cs/orders` | `cs-orders-filter-form`, `cs-orders-status-select`, `cs-orders-filter-customer-input`, `cs-orders-filter-submit`, `cs-orders-filter-reset` | Filter daftar seluruh order |
| `/cs/orders` | `cs-orders-table`, `cs-orders-row-<order_id>`, `cs-orders-status-<order_id>` | Tabel & baris seluruh order |
| `/cs/orders` | `cs-orders-detail-<order_id>`, `cs-orders-process-<order_id>`, `cs-orders-complete-<order_id>`, `cs-orders-refund-open-<order_id>` | Aksi staf per baris order |
| `/cs/orders` | `cs-orders-refund-dialog`, `cs-orders-refund-reason-input`, `cs-orders-refund-cancel`, `cs-orders-refund-submit` | Dialog pengajuan refund atas nama customer |
| `/cs/refunds` | `cs-refunds-heading-text`, `cs-refunds-filter-form`, `cs-refunds-status-select`, `cs-refunds-order-id-input`, `cs-refunds-filter-submit`, `cs-refunds-filter-reset` | Filter antrian refund |
| `/cs/refunds` | `cs-refunds-table`, `cs-refunds-row-<refund_id>`, `cs-refunds-order-link-<refund_id>`, `cs-refunds-status-<refund_id>`, `cs-refunds-amount-<refund_id>` | Baris antrian refund |
| `/cs/refunds` | `cs-refunds-reason-input-<refund_id>`, `cs-refunds-approve-<refund_id>`, `cs-refunds-reject-<refund_id>` | Input alasan keputusan & tombol Approve / Reject |

---

## 5. Halaman Admin (`/admin/*` — Eksklusif `ADMIN`)

| Halaman | `data-testid` | Keterangan |
| --- | --- | --- |
| `/admin/products` | `admin-products-heading-text`, `admin-products-form-panel`, `admin-products-form` | Form tambah/edit produk |
| `/admin/products` | `admin-products-sku-input`, `admin-products-name-input`, `admin-products-category-select`, `admin-products-price-input`, `admin-products-validity-input`, `admin-products-description-input`, `admin-products-active-checkbox` | Field form produk |
| `/admin/products` | `admin-products-submit-button`, `admin-products-cancel-edit` | Simpan & batal edit produk |
| `/admin/products` | `admin-products-filter-form`, `admin-products-search-input`, `admin-products-category-filter`, `admin-products-filter-submit` | Pencarian & filter tabel produk |
| `/admin/products` | `admin-products-table`, `admin-products-row-<sku>`, `admin-products-status-<sku>`, `admin-products-edit-<sku>`, `admin-products-delete-<sku>` | Baris & aksi produk berdasarkan SKU |
| `/admin/promos` | `admin-promos-heading-text`, `admin-promos-form-panel`, `admin-promos-form` | Form tambah/edit promo |
| `/admin/promos` | `admin-promos-code-input`, `admin-promos-type-select`, `admin-promos-value-input`, `admin-promos-max-discount-input`, `admin-promos-min-spend-input`, `admin-promos-quota-input`, `admin-promos-valid-from-input`, `admin-promos-valid-to-input`, `admin-promos-active-checkbox` | Field form promo (`PERCENT` dalam `bps`, `FIXED` dalam Rupiah) |
| `/admin/promos` | `admin-promos-submit-button`, `admin-promos-cancel-edit` | Simpan & batal edit promo |
| `/admin/promos` | `admin-promos-filter-form`, `admin-promos-search-input`, `admin-promos-active-filter`, `admin-promos-filter-submit` | Filter daftar promo |
| `/admin/promos` | `admin-promos-table`, `admin-promos-row-<code>`, `admin-promos-status-<code>`, `admin-promos-edit-<code>`, `admin-promos-delete-<code>` | Baris & aksi promo berdasarkan kode promo |
| `/admin/users` | `admin-users-heading-text`, `admin-users-filter-form`, `admin-users-search-input`, `admin-users-role-filter`, `admin-users-status-filter`, `admin-users-filter-submit`, `admin-users-filter-reset` | Pencarian & filter pengguna |
| `/admin/users` | `admin-users-table`, `admin-users-row-<user_id>`, `admin-users-role-select-<user_id>`, `admin-users-status-select-<user_id>`, `admin-users-save-<user_id>` | Baris & aksi ubah role/status pengguna |
| `/admin/audit-logs` | `admin-audit-heading-text`, `admin-audit-filter-form`, `admin-audit-action-input`, `admin-audit-entity-type-input`, `admin-audit-entity-id-input`, `admin-audit-actor-id-input`, `admin-audit-date-from-input`, `admin-audit-date-to-input`, `admin-audit-filter-submit`, `admin-audit-filter-reset` | Filter viewer audit log (*read-only*) |
| `/admin/audit-logs` | `admin-audit-table`, `admin-audit-row-<log_id>`, `admin-audit-action-<log_id>`, `admin-audit-toggle-<log_id>`, `admin-audit-payload-<log_id>` | Baris audit log & panel inspeksi JSON before/after |
