# Authentication & RBAC Rules (`docs/AUTH_RULES.md`)

Dokumen ini menjelaskan seluruh aturan autentikasi, kebijakan password, mekanisme lockout (`BR-08`), rotasi & pencabutan refresh token (`ADR-001`, `ADR-006`), serta perbedaan otorisasi `401 UNAUTHORIZED` vs `403 FORBIDDEN` di NusaBill.

---

## 1. Ringkasan Konstanta & Kriptografi

| Parameter | Nilai Terkunci | Implementasi |
| --- | --- | --- |
| Algoritma Password Hash | **Argon2id** (`argon2-cffi`) | `app/core/security.py` |
| Kebijakan Password | Minimal **8 karakter**, wajib memuat **minimal 1 huruf** dan **minimal 1 angka** | `app/schemas/auth.py` |
| Access Token | **JWT HS256**, masa berlaku **15 menit** (`900` detik) | Klaim: `sub`, `role`, `type="access"`, `jti`, `iat`, `exp` |
| Refresh Token | **Opaque random token** (`token_urlsafe(48)`), masa berlaku **7 hari** | Hanya **SHA-256 hex digest** (`token_hash`) yang disimpan di tabel `refresh_tokens` |
| Batas Gagal Login (`BR-08`) | **5 kali berturut-turut** -> kunci akun selama **15 menit** | `SELECT ... FOR UPDATE` pada baris `users` |
| Sumber Waktu | **Clock Service UTC** (`app/core/clock.py`) | Seluruh `exp` JWT, `expires_at` refresh token, dan `locked_until` tunduk pada `clock.now()` |

---

## 2. Tabel Aturan per Endpoint

| Endpoint | Akses | Request Body | Sukses | Kemungkinan Error (`code`: HTTP) |
| --- | --- | --- | --- | --- |
| `POST /auth/register` | Publik | `{email, password, full_name}` (`extra="forbid"`, tidak menerima `role`) | `201 Created` (`UserMeResponse` dengan `role="CUSTOMER"` + otomatis membuat `Wallet(balance=0)`) | `VALIDATION_ERROR` (`422` password lemah / format email salah / field tak dikenal), `CONFLICT` (`409` email sudah terdaftar, case-insensitive) |
| `POST /auth/login` | Publik | `{email, password}` | `200 OK` (`{access_token, refresh_token, token_type: "bearer", expires_in: 900}`); mereset `failed_login_count=0`; mencatat `ADMIN_LOGIN` di `audit_logs` bila role `ADMIN` | `AUTH_INVALID_CREDENTIALS` (`401` pesan identik `"Invalid email or password."` baik email tidak ada maupun password salah), `AUTH_LOCKED` (`423` gagal ke-5 atau saat masih dalam window 15 menit, `details.locked_until`), `FORBIDDEN` (`403` akun `SUSPENDED`) |
| `POST /auth/refresh` | Publik (dengan refresh token) | `{refresh_token}` | `200 OK` (`TokenPairResponse` baru; token lama dicabut & ditautkan ke `replaced_by_id`) | `UNAUTHORIZED` (`401` token tidak dikenal / sudah dicabut / sudah expired / *replay* token yang sudah dirotasi), `FORBIDDEN` (`403` akun `SUSPENDED`) |
| `POST /auth/logout` | Publik (dengan refresh token) | `{refresh_token}` | `200 OK` (`{"message": "Logged out successfully."}`, idempotent) | `VALIDATION_ERROR` (`422` payload tidak valid) |
| `POST /auth/change-password` | Terautentikasi (`CUSTOMER`, `CS`, `ADMIN`) | `{current_password, new_password}` | `200 OK` (`{"message": "Password updated successfully."}`; hash diperbarui & seluruh refresh token aktif user dicabut) | `UNAUTHORIZED` (`401` tanpa Bearer token / token expired), `AUTH_INVALID_CREDENTIALS` (`401` `current_password` salah), `VALIDATION_ERROR` (`422` `new_password` lemah), `FORBIDDEN` (`403` akun `SUSPENDED`) |
| `GET /me` | Terautentikasi (`CUSTOMER`, `CS`, `ADMIN`) | — | `200 OK` (`UserMeResponse`) | `UNAUTHORIZED` (`401` tanpa/invalid/expired Bearer token), `FORBIDDEN` (`403` akun `SUSPENDED`) |

---

## 3. Matriks Perbedaan `401 UNAUTHORIZED` vs `403 FORBIDDEN` (RBAC)

Dependency `get_current_user` dan `require_role(*allowed_roles)` di `app/core/deps.py` menegakkan batas tegas antara **identitas belum tervalidasi (401)** dan **identitas valid tetapi tidak berhak (403)**:

| Kondisi Request | Status HTTP | Kode Error | Alasan |
| --- | --- | --- | --- |
| Tanpa header `Authorization` | `401` | `UNAUTHORIZED` | Identitas pemanggil belum diketahui. |
| Format header bukan `Bearer <token>` | `401` | `UNAUTHORIZED` | Skema kredensial tidak valid. |
| Signature JWT salah / token rusak | `401` | `UNAUTHORIZED` | Kredensial tidak dapat dipercaya. |
| Access token sudah melewati `15 menit` (`exp <= clock.now()`) | `401` | `UNAUTHORIZED` | Sesi access token habis; client harus memanggil `POST /auth/refresh`. |
| Kredensial salah saat `login` atau `change-password` | `401` | `AUTH_INVALID_CREDENTIALS` | Bukti autentikasi salah. |
| Token JWT valid, tetapi `user.status == SUSPENDED` | `403` | `FORBIDDEN` | Identitas valid, tetapi akun dibekukan dari sistem. |
| Token JWT valid milik `CUSTOMER` mengakses endpoint `require_role(ADMIN)` | `403` | `FORBIDDEN` | Identitas valid, tetapi role tidak punya hak akses. |
| Token JWT valid milik `CUSTOMER` mengakses resource milik customer lain (`BR-07`, mulai Fase 5) | `404` | `NOT_FOUND` | Mencegah kebocoran eksistensi ID milik customer lain (*IDOR anti-enumeration*). |

---

## 4. Alur Token Refresh, Rotasi, Pencabutan, & Reuse Detection

```mermaid
sequenceDiagram
    participant C as Client
    participant API as FastAPI (/auth/*)
    participant DB as PostgreSQL (refresh_tokens)

    C->>API: POST /auth/login (email, password)
    API->>DB: INSERT refresh_tokens (hash(RT_1), expires=+7d)
    API-->>C: 200 {access_token: AT_1 (15m), refresh_token: RT_1}

    Note over C,API: 15 menit berlalu -> AT_1 kedaluwarsa (401 UNAUTHORIZED)

    C->>API: POST /auth/refresh {refresh_token: RT_1}
    API->>DB: SELECT ... FOR UPDATE WHERE token_hash = hash(RT_1)
    API->>DB: INSERT refresh_tokens (hash(RT_2), expires=+7d)
    API->>DB: UPDATE RT_1 SET revoked_at = now, replaced_by_id = RT_2.id
    API-->>C: 200 {access_token: AT_2 (15m), refresh_token: RT_2}

    alt Skenario A: Logout Normal
        C->>API: POST /auth/logout {refresh_token: RT_2}
        API->>DB: UPDATE RT_2 SET revoked_at = now
        API-->>C: 200 Logged out
        C->>API: POST /auth/refresh {refresh_token: RT_2}
        API-->>C: 401 UNAUTHORIZED (revoked)
    else Skenario B: Replay / Reuse Token Lama (RT_1 dipakai lagi!)
        C->>API: POST /auth/refresh {refresh_token: RT_1}
        API->>DB: Deteksi RT_1.replaced_by_id IS NOT NULL
        API->>DB: UPDATE refresh_tokens SET revoked_at = now WHERE user_id = user.id
        API-->>C: 401 UNAUTHORIZED (seluruh sesi aktif user ikut dicabut!)
    end
```

### Apa yang Terjadi Saat Refresh Token Dicabut?
1. **Access token yang sudah terlanjur terbit tetap berlaku maksimal sampai sisa umurnya habis (<= 15 menit)** karena JWT access token bersifat *stateless*, kecuali akun user diubah menjadi `SUSPENDED` (yang langsung ditolak `403 FORBIDDEN` pada setiap request karena `get_current_user` memuat baris `User` dari DB).
2. **Begitu access token habis (atau client mencoba `POST /auth/refresh`)**, server memeriksa tabel `refresh_tokens` memakai `SHA-256(refresh_token)`:
   - Jika dicabut lewat **logout** atau **change-password** (`revoked_at IS NOT NULL`, `replaced_by_id IS NULL`), server menolak dengan `401 UNAUTHORIZED`.
   - Jika dicabut karena **sudah pernah dirotasi** (`replaced_by_id IS NOT NULL`) dan dikirim ulang (indikasi pencurian refresh token), server langsung **mencabut seluruh refresh token aktif milik user tersebut** dan menolak dengan `401 UNAUTHORIZED`.
