# NusaBill

Aplikasi mini billing & order management yang dirancang khusus sebagai *test subject* deterministik untuk portofolio QA Automation (Playwright TypeScript, API Test, k6, CI/CD).

Sumber kebenaran spesifikasi aturan bisnis, role, state machine, dan kode error ada di [`docs/SPEC.md`](./docs/SPEC.md).

---

## Struktur Folder Monorepo

```text
NusaBill/
├── .github/workflows/       # Pipeline CI/CD GitHub Actions (diisi pada tahap otomasi)
├── backend/                 # Backend FastAPI (Python 3.12, SQLAlchemy 2, Alembic, Pydantic v2)
│   ├── alembic/             # Konfigurasi & versi migrasi database
│   ├── app/
│   │   ├── api/             # HTTP routers (/health, /version, dst.)
│   │   ├── core/            # Konfigurasi env, DB session, middleware X-Request-Id, error handler
│   │   ├── models/          # SQLAlchemy 2 ORM models (mulai Fase 1)
│   │   ├── schemas/         # Pydantic v2 request/response schemas
│   │   ├── services/        # Logika aturan bisnis (mulai Fase 2)
│   │   └── main.py          # App factory FastAPI
│   ├── tests/               # Unit & integration test backend (pytest)
│   ├── alembic.ini
│   ├── Dockerfile
│   └── pyproject.toml
├── docs/                    # Spesifikasi terkunci (SPEC.md) & dokumentasi arsitektur/QA
├── frontend/                # Frontend Next.js (App Router, TypeScript, Tailwind CSS)
│   ├── src/app/
│   ├── Dockerfile
│   └── package.json
├── scripts/                 # Skrip utilitas & seed data (seed.py)
├── tests/                   # Suite QA Automation eksternal
│   ├── api/                 # API automation tests
│   ├── e2e/                 # Playwright E2E tests
│   └── perf/                # k6 performance tests
├── .env.example             # Contoh konfigurasi environment
├── .gitattributes           # Menjaga line-ending LF di Windows untuk Docker
├── docker-compose.yml       # Orkestrasi lokal (postgres, backend, frontend)
├── Makefile                 # Shortcut perintah (Linux/macOS/WSL)
└── package.json             # Shortcut perintah lintas OS (Windows PowerShell / npm)
```

---

## Menjalankan Lokal (Windows & Docker Desktop)

### Prasyarat
- **Docker Desktop** untuk Windows (pastikan engine berstatus *Running* dengan backend WSL 2).
- **Node.js >= 20** (opsional, untuk menjalankan shortcut `npm run ...` dari root).
- **Python >= 3.12** (opsional, jika ingin menjalankan `pytest` langsung di host tanpa Docker).

### 1. Siapkan file `.env`
Di PowerShell dari root repo:

```powershell
Copy-Item .env.example .env
```

### 2. Jalankan seluruh layanan via Docker Compose
Menggunakan npm script (direkomendasikan di Windows PowerShell):

```powershell
npm run up
```

Atau langsung dengan Docker Compose:

```powershell
docker compose up -d --build
```

Periksa status container sampai semuanya `healthy`:

```powershell
docker compose ps
```

### 3. Verifikasi Endpoint Dasar
- **Backend Health (Liveness + DB Readiness):** http://localhost:8000/health -> `{"status":"ok","database":"ok"}`
- **Backend Version:** http://localhost:8000/version -> `{"git_sha":"dev","environment":"development"}`
- **Swagger / OpenAPI Docs:** http://localhost:8000/docs
- **Frontend Placeholder:** http://localhost:3000

### 4. Perintah Standar Monorepo

Di Windows PowerShell gunakan `npm run <script>` (atau `make <target>` di Linux/macOS):

| Aksi | Windows (PowerShell) | Linux / macOS |
| --- | --- | --- |
| Menyalakan semua container | `npm run up` | `make up` |
| Mematikan semua container | `npm run down` | `make down` |
| Menjalankan migrasi Alembic | `npm run migrate` | `make migrate` |
| Menjalankan seed data | `npm run seed` | `make seed` |
| Menjalankan pytest di container | `npm run test` | `make test` |

### 5. Menjalankan Pytest Backend Tanpa Docker (Opsional Lokal)
Jika ingin menjalankan unit test backend langsung di host Windows (termasuk pada mesin dengan Windows Smart App Control yang memblokir `.exe` hasil `venv`):

```powershell
python -m pip install --target "backend/.pydeps" -e "backend[dev]"
npm run test:local
```
