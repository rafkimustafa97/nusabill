# Laporan Performa & Benchmark `k6` (`docs/PERFORMANCE.md`) — NusaBill (Tahap B, Fase B6)

> **Status:** Draf hasil eksekusi nyata profil `K6_PROFILE=quick` (lokal, Docker Desktop Windows). Profil `standard` (durasi penuh, termasuk soak `30m`) dijadwalkan di `nightly.yml` (Fase B7) dan **belum dijalankan**.
> **Acuan:** [`TEST_CASES.md`](./TEST_CASES.md) §11.2 (`TC-PERF-001..005`), [`BUG_INJECTION.md`](./BUG_INJECTION.md) (`BUG_SLOW_CATALOG`), `LSN-017`, `LSN-018` di [`LESSONS.md`](./LESSONS.md).

---

## 1. Metodologi & Lingkungan

| Item | Nilai |
|---|---|
| Runner | Container `grafana/k6` di jaringan `nusabill_default` → `http://backend:8000` (tanpa NAT `localhost` Docker Desktop) |
| Backend | Container `nusabill-backend` mode `dev` (1 proses `uvicorn`, bind-mount), PostgreSQL 16 |
| Autentikasi | Token JWT dibuat **sekali di `setup()`** (Argon2 tidak masuk loop beban) |
| Determinisme | `POST /test/reset` + `POST /test/seed` di `setup()`; `GET /test/invariants` di `teardown()` |
| Profil | `K6_PROFILE=quick` (default) / `standard` |
| Perintah | `npm run k6:smoke \| k6:load \| k6:spike \| k6:concurrency \| k6:benchmark` |

> **Catatan:** angka berasal dari mesin pengembangan tunggal (Docker Desktop, Windows) dan bersifat **indikatif**, bukan jaminan kapasitas produksi.

## 2. Hasil per Skrip (`quick`)

| TC | Skrip | Hasil | Status |
|---|---|---|---|
| `TC-PERF-004` | `concurrency-pay.js` | `25` VU → tepat `5` × `200`, `20` × `409`, `0` tak terduga; saldo akhir `0`; `invariants.ok == true` | `PASS` |
| `TC-PERF-002` | `load-journey.js` | `http_req_failed 0.00%`, `p(95) < 500ms`, `invariant_violations == 0` (`30.3 req/s`) | `PASS` |
| `TC-PERF-003` | `spike.js` | Jendela pemulihan (`30s` pasca-lonjakan `120` VU): `n=957`, `p95=232.5ms` (`<500ms`) | `PASS` (lihat §4) |
| `TC-PERF-001` | `smoke.js` | Normal: katalog `p95=21.9ms`; dengan `BUG_SLOW_CATALOG`: `p95=295.2ms` (exit `99`); pemulihan hijau | `PASS` — **mutan `KILLED`** (`LSN-017`, Opsi A) |
| `TC-PERF-005` | `stress-soak-benchmark.js` | Lihat §3 dan §5 | `PASS` |

## 3. Cerita *Before/After* `BUG_SLOW_CATALOG` (`GET /products`, profil `benchmark`, 5 VU, 20 detik)

| Kondisi | Sampel | p50 | p90 | p95 | p99 | RPS (total) |
|---|---:|---:|---:|---:|---:|---:|
| **After** (`BUG_SLOW_CATALOG=false`) | 888 | `9.6 ms` | `20.4 ms` | `24.4 ms` | `35.9 ms` | `43.5` |
| **Before** (`BUG_SLOW_CATALOG=true`) | 341 | `147.8 ms` | `278.0 ms` | `285.8 ms` | `352.3 ms` | `16.2` |

Threshold `p(95) < 200ms`: *After* `PASS`, *Before* `FAIL` (exit `99`) → **mutan #7 `KILLED` oleh `stress-soak-benchmark.js` dan `smoke.js`** (p95 ≈ `11.7×` lebih lambat, RPS ≈ `2.7×` lebih rendah).

> **Temuan `LSN-017` (selesai, Opsi A):** `smoke.js` semula hanya memakai `category=DATA` (`10` baris) sehingga mutan lolos (`p95=147ms`). Smoke kini menambah request halaman penuh `20` baris; hasil: normal `p95=21.9ms`, mutan `p95=295.2ms` (**`KILLED`**, exit `99`).

## 4. Spike & Batas Kapasitas Mode Dev

- Run pertama (`recovery` dimulai `6s` pasca-lonjakan): `p90 = 30.026 ms` — request tertahan ±30 detik; backend dev tersaturasi pada `120` VU.
- Setelah jendela pemulihan `30s` (sesuai `TC-PERF-003`): `p95 = 232.5 ms`, `p99 = 2636.8 ms`. Sistem **pulih**, tetapi ekor latensi (`p99`) masih tinggi.
- Backend dev (1 proses, pool DB default) bukan konfigurasi produksi; hasil ini dicatat sebagai batasan, bukan target perbaikan Tahap B.

## 5. Stress & Soak (`after`, profil `quick`)

| Mode | VU | Sampel | p50 | p90 | p95 | p99 | RPS |
|---|---|---:|---:|---:|---:|---:|---:|
| `stress` (`5→60→0`, `30s`) — run terakhir | hingga 60 | 2404 | `253.2 ms` | `594.9 ms` | `667.7 ms` | `978.6 ms` | — |
| `stress` — run sebelumnya (varians) | hingga 60 | 1877 | `402.9 ms` | `851.2 ms` | `1043.8 ms` | `1414.2 ms` | `61.2` |
| `soak` (`15` VU, `30s` quick) | 15 | 2784 | `52.2 ms` | `116.0 ms` | `144.8 ms` | `206.9 ms` | `89.0` |

- `stress` bersifat *report-only* untuk latensi (menemukan titik jenuh): `p95` melewati `200ms` mulai ±`30+` VU. `http_req_failed = 0%`.
- `soak` penuh `30 menit` **belum dijalankan** (hanya profil `quick` `30s`); degradasi memori/koneksi jangka panjang **belum terbukti**.

## 6. Batasan yang Diketahui
1. Angka berasal dari satu mesin; tidak ada replikasi antar-run (varians belum diukur).
2. Profil `standard` (load `8m`, spike penuh, soak `30m`) belum dijalankan.
3. Profil `standard` bergantung pada `nightly.yml` (Fase B7) untuk dijalankan terjadwal.
