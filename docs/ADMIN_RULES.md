# Admin User Management, CS Customer Directory, & Audit Log Rules (`docs/ADMIN_RULES.md`)

Dokumen ini mendefinisikan aturan bisnis manajemen pengguna oleh Admin, perlindungan *self-demotion* dan *self-suspension*, pencabutan sesi saat akun dibekukan, endpoint pencarian direktori customer untuk CS, serta katalog lengkap `audit_logs` yang bersifat *append-only* (Fase 9 / `BR-10`, `ADR-013`).

---

## 1. Kontrak Endpoint Admin & Direktori Customer

| Method & Path | Role yang Diizinkan | Query / Request Body | Response Sukses | Kemungkinan Error (`code`: HTTP) |
| --- | --- | --- | --- | --- |
| `GET /admin/users` | **`ADMIN`** | Query opsional: `role` (`CUSTOMER` \| `CS` \| `ADMIN`), `status` (`ACTIVE` \| `SUSPENDED`), `q` (`1..150` karakter pada `email`/`full_name`), `page` (`>=1`), `page_size` (`1..100`) | `200 OK` (`AdminUserListResponse`, urutan `created_at DESC, id DESC`) | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403` `CUSTOMER`/`CS` atau akun `SUSPENDED`), `VALIDATION_ERROR` (`422`) |
| `PATCH /admin/users/{id}` | **`ADMIN`** | `{role?: UserRole, status?: UserStatus}` (`extra="forbid"`, minimal salah satu wajib diisi) | `200 OK` (`AdminUserResponse` + mencatat `USER_UPDATE` di `audit_logs`) | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403` non-Admin, atau Admin menurunkan `role` / men-`SUSPENDED` dirinya sendiri), `NOT_FOUND` (`404`), `VALIDATION_ERROR` (`422` body kosong / nilai enum salah) |
| `GET /admin/audit-logs` | **`ADMIN`** | Query opsional: `actor_id`, `action`, `entity_type`, `entity_id`, `date_from`, `date_to`, `page` (`>=1`), `page_size` (`1..100`) | `200 OK` (`AuditLogListResponse`, urutan `created_at DESC, id DESC`) | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403`), `VALIDATION_ERROR` (`422` `date_from > date_to` atau batas paginasi) |
| `GET /customers` | **`CS`, `ADMIN`** | Query opsional: `q` (`email`/`full_name`), `status`, `page` (`>=1`), `page_size` (`1..100`) | `200 OK` (`CustomerSummaryListResponse`, dikunci khusus `role == CUSTOMER`) | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403` untuk `CUSTOMER`), `VALIDATION_ERROR` (`422`) |

---

## 2. Matriks Otorisasi RBAC

| Endpoint | Anonim (Tanpa Token) | `CUSTOMER` | `CS` | `ADMIN` |
| --- | --- | --- | --- | --- |
| `GET /admin/users` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | **`200 OK`** |
| `PATCH /admin/users/{other_id}` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | **`200 OK`** |
| `PATCH /admin/users/{self_id}` (`role != ADMIN` atau `status = SUSPENDED`) | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | **`403 FORBIDDEN`** *(self-protection)* |
| `GET /admin/audit-logs` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | `403 FORBIDDEN` | **`200 OK`** |
| `PUT` / `PATCH` / `DELETE /admin/audit-logs` | `405 METHOD_NOT_ALLOWED` | `405 METHOD_NOT_ALLOWED` | `405 METHOD_NOT_ALLOWED` | **`405 METHOD_NOT_ALLOWED`** *(immutable)* |
| `GET /customers` | `401 UNAUTHORIZED` | `403 FORBIDDEN` | **`200 OK`** *(hanya data `CUSTOMER`)* | **`200 OK`** *(hanya data `CUSTOMER`)* |

---

## 3. Efek Samping Transaksional pada `PATCH /admin/users/{id}`

Seluruh mutasi pada `PATCH /admin/users/{id}` dijalankan di bawah row lock `SELECT ... FOR UPDATE` dalam **satu transaksi database**:

1. **Perlindungan Akun Diri Sendiri (`Self-Protection`):**
   - Admin tidak bisa menurunkan `role` dirinya sendiri menjadi `CS` atau `CUSTOMER` (`SPEC.md` Bagian 2 -> `403 FORBIDDEN`).
   - Admin tidak bisa membekukan (`status = SUSPENDED`) akun dirinya sendiri (`ADR-013` -> `403 FORBIDDEN`).
   - Seorang Admin tetap dapat mengubah role/status milik **Admin lain** (selama `target_user.id != admin_user.id`).
2. **Pencabutan Sesi Saat `SUSPENDED` & Pemulihan Saat `ACTIVE`:**
   - Ketika `status` ditetapkan menjadi `SUSPENDED`, seluruh `refresh_tokens` aktif (`revoked_at IS NULL`) milik user tersebut langsung dicabut (`revoked_at = clock.now()`). Selain itu, setiap request dengan access token lama langsung ditolak `403 FORBIDDEN` oleh `get_current_user`.
   - Ketika akun `SUSPENDED` diaktifkan kembali menjadi `ACTIVE`, `failed_login_count` direset ke `0` dan `locked_until` dibersihkan (`NULL`), tetapi refresh token lama yang sudah dicabut tetap tidak bisa dipakai ulang (`401 UNAUTHORIZED`).
3. **Jaminan Keberadaan Wallet untuk Role `CUSTOMER`:**
   - Ketika sebuah akun (misal `CS`) diubah menjadi `role = CUSTOMER`, `ensure_user_wallet(db, user.id)` dipanggil secara race-safe sehingga user tersebut otomatis memiliki baris `wallets(balance = 0)`.
4. **Idempotensi *No-Op* & Sanitasi Data Sensitif:**
   - Jika `PATCH /admin/users/{id}` dikirim dengan nilai `role`/`status` yang sama persis dengan kondisi user saat ini (*no-op*), endpoint mengembalikan `200 OK` secara idempoten **tanpa menyisipkan baris `USER_UPDATE` duplikat** ke `audit_logs`.
   - Kolom `password_hash` tidak pernah dimuat ke dalam `AdminUserResponse`, `CustomerSummaryResponse`, maupun `before_payload` / `after_payload` pada `audit_logs`.

---

## 4. Katalog Lengkap `audit_logs` & Jaminan Immutability (`BR-10`)

### A. Daftar Seluruh Aksi yang Tercatat di `audit_logs`

| Kategori | Nilai `action` | `entity_type` | `actor_id` | Isi `before_payload` | Isi `after_payload` | Lokasi Kode |
| --- | --- | --- | --- | --- | --- | --- |
| **Login Admin** | `ADMIN_LOGIN` | `USER` | UUID Admin | `null` | `{email, role}` | `app/services/auth_service.py` |
| **Produk Katalog** | `PRODUCT_CREATE` | `PRODUCT` | UUID Admin | `null` | Snapshot produk baru | `app/services/catalog_service.py` |
| **Produk Katalog** | `PRODUCT_UPDATE` | `PRODUCT` | UUID Admin | Snapshot produk sebelum | Snapshot produk sesudah | `app/services/catalog_service.py` |
| **Produk Katalog** | `PRODUCT_DELETE` *(soft)* | `PRODUCT` | UUID Admin | Snapshot produk (`active=true`) | Snapshot produk (`active=false`) | `app/services/catalog_service.py` |
| **Promo Diskon** | `PROMO_CREATE` | `PROMO` | UUID Admin | `null` | Snapshot promo baru | `app/services/promo_service.py` |
| **Promo Diskon** | `PROMO_UPDATE` | `PROMO` | UUID Admin | Snapshot promo sebelum | Snapshot promo sesudah | `app/services/promo_service.py` |
| **Promo Diskon** | `PROMO_DELETE` *(soft)* | `PROMO` | UUID Admin | Snapshot promo sebelum | Snapshot promo (`active=false`) | `app/services/promo_service.py` |
| **Manajemen User** | `USER_UPDATE` | `USER` | UUID Admin | `{email, full_name, role, status}` sebelum | `{email, full_name, role, status}` sesudah | `app/services/admin_service.py` |
| **Keputusan Refund** | `REFUND_APPROVE` | `REFUND` | UUID CS / Admin | Snapshot refund (`REQUESTED`) & status order | Snapshot refund (`APPROVED`) & `REFUNDED` | `app/services/refund_service.py` |
| **Keputusan Refund** | `REFUND_REJECT` | `REFUND` | UUID CS / Admin | Snapshot refund (`REQUESTED`) & status order | Snapshot refund (`REJECTED`, `decision_reason`) | `app/services/refund_service.py` |
| **Event Sistem** | `LATE_CALLBACK_ON_EXPIRED_ORDER` | `ORDER` | `null` *(SYSTEM)* | `{order_status}` | `{attempt_id}` | `app/services/payment_service.py` |

### B. Pertahanan Berlapis Append-Only (`Tamper-Proof`)

1. **Lapis API (FastAPI):** Router `/admin/audit-logs` hanya menyediakan `GET`. Percobaan `PUT`, `PATCH`, atau `DELETE` ditolak dengan `405 METHOD_NOT_ALLOWED` / `404 NOT_FOUND`.
2. **Lapis ORM (SQLAlchemy):** Model `AuditLog` hanya mewarisi `CreatedAtMixin` (tanpa kolom `updated_at`) dan tidak memiliki helper update/delete di layer service.
3. **Lapis Database (PostgreSQL Trigger `trg_audit_logs_immutable`):** Sekalipun seseorang mengeksekusi raw SQL `UPDATE audit_logs ...` atau `DELETE FROM audit_logs ...` langsung melalui sesi database, trigger `BEFORE UPDATE OR DELETE ON audit_logs` melempar exception PostgreSQL dan membatalkan transaksi.
