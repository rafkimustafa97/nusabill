# Production & Staging Deployment Guide (`docs/DEPLOYMENT.md`)

Panduan ini menjelaskan langkah demi langkah men-deploy **NusaBill** ke dua lingkungan cloud terpisah (**Staging** untuk E2E/CI otomasi QA dan **Demo** untuk dipamerkan ke rekruter), arsitektur koneksi **Supabase PostgreSQL (`5432` vs `6543`)**, serta checklist keamanan dasar.

---

## 1. Topologi Arsitektur & Dua Lingkungan (`Staging` vs `Demo`)

```mermaid
flowchart LR
    Browser["Browser / Playwright"] --> Vercel["Frontend Next.js (Vercel)"]
    Vercel -->|BFF Server-to-Server HTTP| API["FastAPI Container (Render / Railway)"]
    API -->|Runtime App Queries :6543| Pooler["Supabase Transaction Pooler (Port 6543)"]
    Alembic["Alembic Migrations :5432"] -->|DDL & Advisory Locks| DirectDB["Supabase Session/Direct (Port 5432)"]
    Pooler --> PG[("Supabase PostgreSQL 16")]
    DirectDB --> PG
```

> **Mengapa FastAPI di Container (Render/Railway), BUKAN Serverless Vercel?**
> FastAPI membutuhkan koneksi database ber-pool stabil, in-memory virtual clock (`/test/clock`), state fake gateway (`/test/payment-mode`), serta bebas *serverless cold-start jitter* agar pengukuran latensi dan *smoke test* deterministik.

### Perbandingan Konfigurasi Lingkungan `Staging` vs `Demo`

Pisahkan menjadi **2 project Supabase**, **2 service backend Render/Railway**, dan **2 deployment/environment Vercel** agar eksekusi `POST /test/reset` di CI tidak pernah menghapus data demo rekruter:

| Aspek | Lingkungan **Staging** (Target E2E & CI) | Lingkungan **Demo** (Showcase Rekruter) |
| :--- | :--- | :--- |
| `APP_ENV` | `staging` | `demo` *(atau `production`)* |
| Endpoint `/test/*` | **AKTIF** (wajib header `X-Test-Secret` kuat) | **NONAKTIF (`404 NOT_FOUND` permanen)** |
| Feature Flag `BUG_*` | Dapat diuji via `/test/bugs` atau env | **DIPAKSA `False` permanen (`ADR-016`, `ADR-018`)** |
| Database Supabase | Project `nusabill-staging` | Project `nusabill-demo` |
| Data Awal | Direset otomatis oleh suite test (`/test/reset`) | Diisi `scripts/seed.py` (13 user, 30 produk, 5 promo, 50 order) |

---

## 2. Supabase PostgreSQL: Kapan Memakai Port `5432` vs `6543` & Dampaknya pada Alembic

Supabase menyediakan koneksi melalui **Supavisor** dalam dua mode port yang memiliki perilaku sangat berbeda:

| Port & Mode | Kapan Dipakai | Karakteristik & Dampak pada `psycopg3` / `Alembic` |
| :--- | :--- | :--- |
| **Port `6543`** *(Transaction Pooler Mode)* | **Runtime Aplikasi (`DATABASE_URL`)** pada container FastAPI di Render/Railway. | Koneksi fisik PostgreSQL dipinjam hanya selama **1 transaksi (`BEGIN..COMMIT`)** lalu dikembalikan ke pool. Mencegah kehabisan `max_connections` saat trafik melonjak. **Jebakan `psycopg3`:** secara default `psycopg3` membuat *server-side prepared statement* setelah 5 query (`prepare_threshold=5`), yang akan error `DuplicatePreparedStatement` bila koneksi berpindah antar transaksi. Di [`backend/app/core/database.py`](../backend/app/core/database.py), NusaBill otomatis mendeteksi port `:6543` dan mengatur `connect_args={"prepare_threshold": None}`. |
| **Port `5432`** *(Session Pooler / Direct Connection)* | **Migrasi Skema (`DIRECT_DATABASE_URL`)** untuk `alembic upgrade head` & `alembic downgrade`. | Satu koneksi fisik dipegang penuh selama sesi berlangsung. **Dampak pada Alembic:** Migrasi DDL (`CREATE TABLE`, `ALTER TYPE`, `CREATE TRIGGER`) memerlukan *session-level lock*, tabel sementara/session state, dan *prepared statements* stabil yang tidak kompatibel atau berisiko menggantung di *transaction pooler* `:6543`. Di [`backend/alembic/env.py`](../backend/alembic/env.py), Alembic selalu memprioritaskan `DIRECT_DATABASE_URL` (port `5432`) bila diset. |

**Format URL di Environment Variable Backend:**
```ini
# Runtime aplikasi (Port 6543 - Transaction Pooler)
DATABASE_URL=postgresql+psycopg://postgres.<PROJECT_REF>:<DB_PASSWORD>@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres

# Khusus Alembic migration (Port 5432 - Session Mode)
DIRECT_DATABASE_URL=postgresql+psycopg://postgres.<PROJECT_REF>:<DB_PASSWORD>@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres
```
*(Perhatikan prefix skema wajib **`postgresql+psycopg://`** agar SQLAlchemy 2 memakai driver `psycopg` v3).*

---

## 3. Langkah Demi Langkah Deployment

### Langkah 1: Siapkan 2 Project Supabase (`Staging` & `Demo`)
1. Buat project `nusabill-staging` dan `nusabill-demo` di dashboard Supabase (pilih region terdekat, mis. Singapore `ap-southeast-1`).
2. Buka **Project Settings -> Database -> Connection string -> URI**:
   - Salin URI **Transaction pooler (port `6543`)**, ubah `postgresql://` menjadi `postgresql+psycopg://` -> simpan untuk `DATABASE_URL`.
   - Salin URI **Session pooler (port `5432`)**, ubah `postgresql://` menjadi `postgresql+psycopg://` -> simpan untuk `DIRECT_DATABASE_URL`.

### Langkah 2: Deploy Backend FastAPI Container ke Render atau Railway
Repository sudah dilengkapi [`backend/Dockerfile`](../backend/Dockerfile) multi-stage (stage akhir default `prod`: user non-root `appuser` UID `10001`, tanpa dev package, built-in `HEALTHCHECK /health`, dan dukungan `$PORT`), [`render.yaml`](../render.yaml), serta [`railway.json`](../railway.json).

1. **Generate Secret Kuat (minimal 32 karakter acak per lingkungan):**
   ```bash
   python -c "import secrets; print(secrets.token_urlsafe(40))"
   ```
   *(Backend memiliki guard *fail-fast* `ADR-005`: aplikasi akan menolak menyala di `staging`/`demo`/`production` bila `JWT_SECRET`, `WEBHOOK_SECRET`, atau `TEST_SECRET` masih memakai nilai default `.env.example`, atau `CORS_ORIGINS` berisi `*`).*
2. **Pada Render (Blueprint `render.yaml` atau Web Service -> Docker):**
   - Root Directory: `backend` | Dockerfile Path: `./Dockerfile` | Health Check Path: `/health`.
   - Isi environment variables untuk **Staging**:
     - `APP_ENV=staging`
     - `DATABASE_URL=<URI Supabase Staging port 6543>`
     - `DIRECT_DATABASE_URL=<URI Supabase Staging port 5432>`
     - `JWT_SECRET=<secret acak >=32 karakter>`
     - `WEBHOOK_SECRET=<secret acak kuat>`
     - `TEST_SECRET=<secret acak kuat khusus CI Playwright>`
     - `CORS_ORIGINS=https://nusabill-staging.vercel.app`
   - Isi environment variables untuk **Demo**:
     - `APP_ENV=demo` *(otomatis menonaktifkan `/test/*` -> `404` dan seluruh `BUG_*` -> `False`)*
     - `DATABASE_URL=<URI Supabase Demo port 6543>`
     - `DIRECT_DATABASE_URL=<URI Supabase Demo port 5432>`
     - `JWT_SECRET=<secret acak >=32 karakter berbeda dari staging>`
     - `WEBHOOK_SECRET=<secret acak kuat berbeda dari staging>`
     - `CORS_ORIGINS=https://nusabill-demo.vercel.app`
3. **Pada Railway (Alternatif):**
   - Hubungkan repo GitHub -> Railway otomatis membaca [`railway.json`](../railway.json) (`backend/Dockerfile`, `healthcheckPath: /health`) -> isi variabel environment yang sama seperti di atas.

### Langkah 3: Jalankan Migrasi Alembic & Seed Data Demo
Jalankan dari mesin lokal (atau Render/Railway Shell) menghadap database cloud masing-masing:

```bash
# 1. Jalankan migrasi skema (memakai DIRECT_DATABASE_URL port 5432)
cd backend
DIRECT_DATABASE_URL="postgresql+psycopg://...:5432/postgres" \
DATABASE_URL="postgresql+psycopg://...:6543/postgres" \
alembic upgrade head

# 2. Jalankan seed data demo lengkap (1 Admin, 2 CS, 10 Customer, 30 Produk, 5 Promo, 50 Order)
cd ..
DATABASE_URL="postgresql+psycopg://...:6543/postgres" python scripts/seed.py
```
*(Jika dijalankan langsung dari dalam shell container `prod` Render/Railway yang root-nya `/app`: `alembic upgrade head` lalu `python -c "from app.core.database import SessionLocal; from app.services.seed_service import seed_demo_dataset; db=SessionLocal(); print(seed_demo_dataset(db)); db.close()"`).*

### Langkah 4: Deploy Frontend Next.js ke Vercel
1. Impor repositori GitHub di Vercel dan atur **Root Directory** ke `frontend` (otomatis membaca [`frontend/vercel.json`](../frontend/vercel.json)).
2. Set Environment Variables di Vercel:
   - **Project Staging:**
     - `NEXT_PUBLIC_API_URL=https://<nama-service-staging>.onrender.com`
     - `INTERNAL_API_URL=https://<nama-service-staging>.onrender.com`
   - **Project Demo:**
     - `NEXT_PUBLIC_API_URL=https://<nama-service-demo>.onrender.com`
     - `INTERNAL_API_URL=https://<nama-service-demo>.onrender.com`
3. Setelah domain Vercel aktif, pastikan nilainya persis cocok (tanpa trailing slash) dengan `CORS_ORIGINS` pada backend terkait.

### Langkah 5: Verifikasi Pasca-Deploy (Smoke Check)
```bash
# 1. Pastikan healthcheck & koneksi DB hijau (200 {"status":"ok","database":"ok"})
curl -i https://<api-host>/health

# 2. Pastikan di lingkungan DEMO endpoint /test/* tertutup rapat (WAJIB 404 NOT_FOUND)
curl -i https://<demo-api-host>/test/invariants -H "X-Test-Secret: apa-pun"

# 3. Pastikan di lingkungan STAGING endpoint /test/* hanya terbuka dengan X-Test-Secret benar (200 OK)
curl -i https://<staging-api-host>/test/invariants -H "X-Test-Secret: <STAGING_TEST_SECRET>"
```

---

## 4. Checklist Keamanan Dasar Pra-Rilis

- [ ] **1. Manajemen Secret & Anti-Placeholder (`ADR-005`, `ADR-018`):**
  - `.env` tidak pernah ter-commit ke Git (hanya `.env.example` berisi placeholder).
  - `JWT_SECRET` minimal 32 karakter kriptografis acak dan berbeda antara `staging` dan `demo`.
  - `WEBHOOK_SECRET` dan `TEST_SECRET` diganti dengan token acak kuat (`TEST_SECRET` hanya disimpan di GitHub Actions Secrets + env backend `staging`, tidak pernah diekspos ke `NEXT_PUBLIC_*`).
- [ ] **2. Isolasi Endpoint `/test/*` & Bug Flags (`ADR-008`, `ADR-016`, `ADR-018`):**
  - Lingkungan publik demo memakai `APP_ENV=demo` atau `APP_ENV=production` sehingga seluruh `/test/*` mengembalikan `404 NOT_FOUND` dan seluruh `BUG_*` terkunci `False`.
  - Perbandingan `X-Test-Secret` di `staging` memakai `secrets.compare_digest` dan `X-Webhook-Signature` memakai `hmac.compare_digest` (tahan *timing attack*).
- [ ] **3. CORS Ketat (`app/main.py` & `app/core/config.py`):**
  - Wildcard `*` pada `CORS_ORIGINS` ditolak otomatis oleh validator konfigurasi di luar `development`/`test`.
  - `allow_methods` dan `allow_headers` dikunci ke daftar eksplisit (`GET, POST, PUT, PATCH, DELETE, OPTIONS` dan header resmi NusaBill), bukan `["*"]`.
- [ ] **4. Proteksi Brute-Force / Rate Limit Login (`BR-08` & Edge Protection):**
  - Di level aplikasi/DB: `POST /auth/login` mengunci baris user (`SELECT ... FOR UPDATE`), melakukan verifikasi Argon2id *constant-time* (termasuk *dummy hash* untuk mencegah *email enumeration*), dan mengunci akun selama **15 menit (`423 AUTH_LOCKED`)** setelah **5 kali gagal berturut-turut** (`BR-08`).
  - Di level jaringan cloud: aktifkan pembatasan laju IP (*IP rate limiting* / WAF, mis. Cloudflare / Render proxy limit ~20 req/menit pada `/auth/login`) di depan lingkungan publik untuk meredam banjir trafik DDoS Argon2.
- [ ] **5. Keamanan Container & Sesi Browser (`ADR-017`):**
  - Container produksi berjalan di bawah user non-root (`appuser`, UID `10001`).
  - Token sesi di frontend disimpan di cookie `httpOnly; SameSite=Lax; Secure` (saat `NODE_ENV=production`), disertai header keamanan `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, dan `Referrer-Policy` di `vercel.json`.
