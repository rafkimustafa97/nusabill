# Inventaris Halaman UI & `data-testid` (`docs/UI_INVENTORY.md`)

Dokumen ini merangkum seluruh **`16` rute halaman** Next.js 15 App Router (`frontend/src/app/`), lapisan proxy BFF `httpOnly` cookie, aturan visibilitas role, serta selector `data-testid` kunci (daftar atribut lengkap per elemen tersedia di [`docs/UI_TESTIDS.md`](./UI_TESTIDS.md) dan diagram alur di [`docs/UI_FLOWS.md`](./UI_FLOWS.md)).

---

## 1. Lapisan BFF & Komponen Global

- **BFF Session & Backend Proxy (`frontend/src/app/api/`):**
  - `POST /api/session/login`, `POST /api/session/logout`, `GET /api/session/me`, dll. menyimpan `nusabill_access_token` (15m) & `nusabill_refresh_token` (7d) sebagai cookie `httpOnly` (`SameSite=Lax`), kompatibel langsung dengan Playwright `storageState`.
  - `/api/backend/[...path]` meneruskan request JSON maupun HTML (`GET /api/backend/orders/<id>/invoice`) beserta header `Idempotency-Key` dan `X-Request-Id` ke FastAPI, serta melakukan *transparent refresh* saat menerima `401` dan refresh cookie masih berlaku.
- **Navigasi & Modal Ganti Password (`AppShell.tsx`):**
  - `nav-header-bar`, `nav-brand-link`, `nav-user-role`, `nav-user-email`, `nav-change-password-open`, `nav-logout-button`, `nav-menu-list`.
  - Menu `CUSTOMER`: `nav-catalog-link`, `nav-orders-link`, `nav-wallet-link`, `nav-refunds-link`.
  - Menu `CS` & `ADMIN`: `nav-cs-customers-link`, `nav-cs-orders-link`, `nav-cs-refunds-link`.
  - Menu tambahan eksklusif `ADMIN`: `nav-admin-products-link`, `nav-admin-promos-link`, `nav-admin-users-link`, `nav-admin-audit-logs-link`.
  - Modal Ganti Password: `password-modal-dialog`, `password-current-input`, `password-new-input`, `password-cancel-button`, `password-submit-button`.
- **Feedback, Paginasi, & Halaman `403` (`Feedback.tsx`):**
  - Pola per `<area>`: `<area>-error-alert`, `<area>-error-code`, `<area>-error-message`, `<area>-error-request-id`, `<area>-loading-state`, `<area>-empty-state`, `<area>-pagination-bar`, `<area>-pagination-info`, `<area>-pagination-prev`, `<area>-pagination-next`.
  - Toast: `toast-banner-alert`, `toast-message-text`, `toast-dismiss-button`.
  - **Halaman `403 FORBIDDEN` Eksplisit:** `forbidden-page-view`, `forbidden-code-text`, `forbidden-heading-text`, `forbidden-message-text`, `forbidden-current-role`, `forbidden-required-roles`, `forbidden-home-link`.

---

## 2. Inventaris `16` Rute Halaman Next.js

| # | URL Halaman | Role yang Diizinkan | Area `<area>` Feedback | Elemen & `data-testid` Kunci |
|---:|---|---|---|---|
| 1 | `/` | Semua (Router Sesi) | — | Redirect otomatis ke `/login` (anonim), `/catalog` (`CUSTOMER`), `/cs/customers` (`CS`), atau `/admin/products` (`ADMIN`). |
| 2 | `/login` | Anonim *(terautentikasi di-redirect ke beranda role)* | `login` | `login-card-panel`, `login-email-input`, `login-password-input`, `login-submit-button`, `login-register-link`, `login-error-alert`, `login-error-code` *(memvalidasi `?next=` via `resolvePostLoginTarget` per `LSN-005`)*. |
| 3 | `/register` | Semua | `register` | `register-fullname-input`, `register-email-input`, `register-password-input`, `register-submit-button`, `register-login-link`. |
| 4 | `/catalog` | Khusus `CUSTOMER` *(`CS`/`ADMIN` -> `forbidden-page-view`)* | `catalog` | Filter: `catalog-search-input`, `catalog-category-select`, `catalog-min-price-input`, `catalog-max-price-input`, `catalog-sort-select`, `catalog-filter-submit`, `catalog-filter-reset`. Tabel: `catalog-products-table`, `catalog-row-<sku>`, `catalog-detail-link-<sku>`, `catalog-price-<sku>` (`data-amount`), `catalog-add-cart-<sku>`, `catalog-buy-now-<sku>`. Keranjang: `catalog-cart-panel`, `catalog-cart-item-<sku>`, `catalog-cart-qty-<sku>`, `catalog-cart-draft-checkbox`, `catalog-cart-checkout-button`. |
| 5 | `/catalog/[id]` | Khusus `CUSTOMER` *(`CS`/`ADMIN` -> `forbidden-page-view`)* | `product` | `product-detail-card`, `product-sku-text`, `product-price-text` (`data-amount`), `product-qty-input`, `product-subtotal-preview`, `product-draft-checkbox`, `product-order-submit`. |
| 6 | `/orders` | Khusus `CUSTOMER` *(`CS`/`ADMIN` -> `forbidden-page-view`)* | `orders` | `orders-status-select`, `orders-date-from-input`, `orders-date-to-input`, `orders-filter-submit`, `orders-list-table`, `orders-row-<order_id>`, `orders-status-<order_id>`, `orders-total-<order_id>`, `orders-detail-link-<order_id>`. |
| 7 | `/orders/[id]` | `CUSTOMER` (pemilik; `404` milik orang lain `BR-07`), `CS`, `ADMIN` | `order` | Ringkasan: `order-status-badge`, `order-subtotal-amount`, `order-discount-amount`, `order-total-amount`, `order-items-table`.<br>• **Unpaid (`DRAFT`/`PENDING_PAYMENT`):** `order-promo-input`, `order-promo-apply`, `order-promo-remove`, `order-submit-button` (`DRAFT`), `order-pay-note-input`, `order-pay-button`, `order-cancel-button`.<br>• **Invoice (`PAID`+):** `order-invoice-panel`, `order-invoice-preview-toggle`, `order-invoice-open-link`, `order-invoice-iframe` (dokumen HTML memuat `invoice-document-view`, `invoice-number-text`, `invoice-total-amount`, `invoice-row-<sku>`).<br>• **Fulfillment Staf (`CS`/`ADMIN`):** `order-fulfillment-process-button`, `order-fulfillment-complete-button`.<br>• **Refund (`PAID`/`COMPLETED`):** `order-refund-reason-input`, `order-refund-submit`. |
| 8 | `/wallet` | Khusus `CUSTOMER` *(`CS`/`ADMIN` -> `forbidden-page-view`)* | `wallet` | `wallet-balance-amount` (`data-amount`), `wallet-preset-50000`, `wallet-preset-100000`, `wallet-preset-500000`, `wallet-topup-amount-input`, `wallet-topup-submit`, `wallet-ledger-type-select`, `wallet-ledger-table`, `wallet-ledger-row-<entry_id>`. |
| 9 | `/refunds` | Khusus `CUSTOMER` *(`CS`/`ADMIN` -> `forbidden-page-view`)* | `refunds` | `refunds-status-select`, `refunds-list-table`, `refunds-row-<refund_id>`, `refunds-order-link-<refund_id>`, `refunds-status-<refund_id>`, `refunds-amount-<refund_id>`. |
| 10 | `/cs/customers` | `CS`, `ADMIN` *(`CUSTOMER` -> `forbidden-page-view`)* | `cs-customers` | `cs-customers-search-input`, `cs-customers-status-select`, `cs-customers-filter-submit`, `cs-customers-table`, `cs-customers-row-<user_id>`, `cs-customers-create-order-<user_id>`, `cs-customers-view-orders-<user_id>`. |
| 11 | `/cs/orders` | `CS`, `ADMIN` *(`CUSTOMER` -> `forbidden-page-view`)* | `cs-orders` | Buat on-behalf: `cs-orders-customer-select`, `cs-orders-customer-id-input`, `cs-orders-product-select`, `cs-orders-qty-input`, `cs-orders-draft-checkbox`, `cs-orders-create-submit`. Tabel & aksi: `cs-orders-table`, `cs-orders-row-<order_id>`, `cs-orders-process-<order_id>`, `cs-orders-complete-<order_id>`, `cs-orders-refund-open-<order_id>`, `cs-orders-refund-dialog`, `cs-orders-refund-reason-input`, `cs-orders-refund-submit`. |
| 12 | `/cs/refunds` | `CS`, `ADMIN` *(`CUSTOMER` -> `forbidden-page-view`)* | `cs-refunds` | `cs-refunds-status-select`, `cs-refunds-order-id-input`, `cs-refunds-table`, `cs-refunds-row-<refund_id>`, `cs-refunds-reason-input-<refund_id>`, `cs-refunds-approve-<refund_id>`, `cs-refunds-reject-<refund_id>`. |
| 13 | `/admin/products` | Khusus `ADMIN` *(`CUSTOMER`/`CS` -> `forbidden-page-view`)* | `admin-products` | `admin-products-sku-input`, `admin-products-name-input`, `admin-products-category-select`, `admin-products-price-input`, `admin-products-validity-input`, `admin-products-active-checkbox`, `admin-products-submit-button`, `admin-products-table`, `admin-products-row-<sku>`, `admin-products-edit-<sku>`, `admin-products-delete-<sku>`. |
| 14 | `/admin/promos` | Khusus `ADMIN` *(`CUSTOMER`/`CS` -> `forbidden-page-view`)* | `admin-promos` | `admin-promos-code-input`, `admin-promos-type-select`, `admin-promos-value-input`, `admin-promos-max-discount-input`, `admin-promos-min-spend-input`, `admin-promos-quota-input`, `admin-promos-valid-from-input`, `admin-promos-valid-to-input`, `admin-promos-active-checkbox`, `admin-promos-submit-button`, `admin-promos-row-<code>`, `admin-promos-edit-<code>`, `admin-promos-delete-<code>`. |
| 15 | `/admin/users` | Khusus `ADMIN` *(`CUSTOMER`/`CS` -> `forbidden-page-view`)* | `admin-users` | `admin-users-search-input`, `admin-users-role-filter`, `admin-users-status-filter`, `admin-users-table`, `admin-users-row-<user_id>`, `admin-users-role-select-<user_id>`, `admin-users-status-select-<user_id>`, `admin-users-save-<user_id>`. |
| 16 | `/admin/audit-logs` | Khusus `ADMIN` *(`CUSTOMER`/`CS` -> `forbidden-page-view`)* | `admin-audit` | `admin-audit-action-input`, `admin-audit-entity-type-input`, `admin-audit-entity-id-input`, `admin-audit-actor-id-input`, `admin-audit-date-from-input`, `admin-audit-date-to-input`, `admin-audit-filter-submit`, `admin-audit-table`, `admin-audit-row-<log_id>`, `admin-audit-toggle-<log_id>`, `admin-audit-payload-<log_id>`. |
