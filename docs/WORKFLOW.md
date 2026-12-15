# Engineering Workflow & Governance Protocol (`docs/WORKFLOW.md`)

Dokumen ini menjabarkan protokol operasional rinci pendamping [`AGENTS.md`](../AGENTS.md) untuk menjaga determinisme, ketertelusuran aturan bisnis, keamanan repositori publik, dan disiplin pengujian pada proyek NusaBill.

---

## 1. Hierarki Sumber Kebenaran & Resolusi Pertentangan

Urutan prioritas dokumen dari tertinggi ke terendah:
1. **Instruksi terbaru dari pemilik proyek di percakapan saat ini**
2. **[`docs/SPEC.md`](./SPEC.md)** *(spesifikasi aturan bisnis terkunci)*
3. **[`docs/DECISIONS.md`](./DECISIONS.md)** *(keputusan arsitektur & skema `ADR-*` yang telah disetujui)*
4. **`docs/*.md` lain dan [`AGENTS.md`](../AGENTS.md)** *(dokumen aturan modul, workflow, dan lessons)*
5. **Kode aplikasi yang ada**

**Protokol saat ditemukan pertentangan:**
- Ikuti sumber dengan tingkat lebih tinggi.
- **Hentikan pekerjaan** pada bagian yang bertentangan (jangan mengubah dokumen maupun kode secara sepihak).
- Laporkan lokasi eksak pertentangan (nama file + nomor baris), berikan evaluasi kritis dan rekomendasi penyelesaian, lalu tunggu keputusan pemilik proyek.
- **Kode yang sudah terlanjur ditulis tidak pernah menjadi alasan untuk mengubah dokumen spesifikasi.**

---

## 2. Checklist Awal Fase / Tugas Baru

Sebelum menulis atau mengubah satu baris pun kode aplikasi pada fase baru:

- [ ] **1. Baca Konteks Wajib:** Baca penuh `AGENTS.md`, `docs/SPEC.md`, `docs/DECISIONS.md`, `docs/LESSONS.md`, dan dokumen `docs/*.md` fase terkait.
- [ ] **2. Sebutkan Acuan Aturan:** Cantumkan secara eksplisit konstanta, `BR-*`, dan `ADR-*` yang berlaku pada tugas tersebut.
- [ ] **3. Audit Scope Ketat:** Bandingkan daftar endpoint, tabel/kolom, dan fitur yang direncanakan dengan scope fase. Dilarang menambah endpoint, kolom, tabel, fitur, atau package baru di luar scope (bila bermanfaat, tulis sebagai *usulan terpisah*, jangan dimasukkan ke rencana eksekusi sebelum disetujui).
- [ ] **4. Deteksi Ambiguitas:** Jika ada celah atau tafsir ganda pada aturan bisnis:
  - Berhenti sebelum coding.
  - Jelaskan ambiguitasnya secara spesifik.
  - Sajikan **2–3 opsi** yang masing-masing disertai evaluasi kritis (*best-practice*, integritas data, keamanan, *testability*) serta tandai **1 rekomendasi terbaik**.
- [ ] **5. Evaluasi Kritis per Poin Fase:** Untuk **setiap poin/butir** pada spesifikasi fase yang akan dikerjakan, tuliskan evaluasi kritis dan saran terbaik (*edge case*, *race condition*, keamanan, integritas DB, dan kemudahan uji otomasi QA).
- [ ] **6. Rencana File & Test:** Daftarkan seluruh file yang akan dibuat/diubah beserta skenario test baru yang akan ditambahkan, lalu **tunggu persetujuan eksplisit pemilik proyek** (kecuali untuk perbaikan kecil yang sudah disetujui langsung).

---

## 3. Protokol Implementasi & Disiplin Pengujian

1. **Struktur Kode:** Fungsi kecil dan fokus, *type hint* lengkap, docstring singkat pada logika bisnis, waktu selalu melalui `app/core/clock.py` (UTC), uang integer Rupiah, persentase integer `bps` (`10000 = 100%`), line-ending `LF`.
2. **Verifikasi Merah-ke-Hijau untuk Perubahan Perilaku:**
   - Setiap perubahan perilaku atau perbaikan bug wajib memiliki test yang terbukti **gagal sebelum perubahan** dan **lulus sesudah perubahan**.
3. **Larangan Manipulasi Test:**
   - Dilarang keras menghapus, melemahkan *assertion*, menambah `skip`/`xfail`, atau melonggarkan validasi agar test terlihat hijau.
   - Bila sebuah test lama keliru karena perubahan aturan yang sah, jelaskan kesalahannya kepada pemilik proyek dan minta persetujuan sebelum mengubah test tersebut.
4. **Bukti Nyata (Anti-Klaim Absolut Tanpa Bukti):**
   - Jalankan seluruh test suite (`pytest`) sebelum menyatakan pekerjaan selesai.
   - Laporkan perintah yang dijalankan dan output aslinya (`X passed, Y failed in Zs`).
   - Dilarang menulis klaim absolut seperti *"sempurna"*, *"100% benar"*, atau *"0 selisih"* tanpa menyertakan perintah pemeriksaan dan output nyata yang membuktikannya.

---

## 4. Checklist Akhir Fase & Protokol Pra-Push Keamanan

Sebelum menyerahkan hasil fase untuk direview dan sebelum menjalankan `git commit` / `git push`:

- [ ] **1. Full Test Suite:** Seluruh test suite dijalankan dan hasil lulus/gagal dilaporkan apa adanya (untuk fitur UI/auth multi-role, wajib mencakup verifikasi pergantian role berurutan `Role A -> Logout -> Role B` tanpa polusi state/URL redirect `?next=` sesuai `LSN-005`).
- [ ] **2. Penjelasan Gaya QA Engineer:** Jelaskan alur data, transaksi/penguncian DB yang terjadi, alasan desain, dan *edge case* yang ditangani.
- [ ] **3. Evaluasi Kritis Akhir per Poin Fase:** Sertakan evaluasi kritis dan saran pengujian/risiko untuk **setiap poin** pada fase yang baru diselesaikan.
- [ ] **4. Pencatatan Track Record Temuan & Perbaikan (`docs/LESSONS.md`):** Pastikan setiap bug, kendala build/lingkungan, koreksi pemilik proyek, temuan ambiguitas/konflik dokumen, keputusan teknis baru, atau hampir-pelanggaran yang muncul selama fase tersebut telah dicatat lengkap (**temuan + akar masalah + perbaikan yang diterapkan & bukti verifikasi + pencegahan**) sesuai Bagian 7.
- [ ] **5. Izin Commit & Push Eksplisit:** Jangan pernah menjalankan `git commit`, `git push`, `git push --force`, atau mengubah remote tanpa izin eksplisit pemilik proyek setelah review.
- [ ] **6. Pemindaian Secret Wajib Sebelum Push Publik:**
  - Pastikan `.env` dan file catatan pribadi masuk `.gitignore` dan **tidak** ter-*stage* (`git status -s` & `git diff --cached --name-only`).
  - Pastikan hanya `.env.example` (dengan nilai placeholder, bukan secret nyata) yang ter-commit.
  - Pindai staged diff (`git diff --cached`) terhadap kebocoran kredensial, token, password, API key, atau `TEST_SECRET` produksi/staging asli.
  - **Tampilkan hasil pemeriksaan secret dan daftar file ter-stage** di percakapan sebelum mengeksekusi `git push`.

---

## 5. Format Standar Laporan Akhir Tugas

Setiap akhir tugas/fase wajib menggunakan struktur laporan berikut:

```markdown
### Laporan Akhir Tugas
1. **Apa yang Diubah:** Daftar file yang dibuat/diubah beserta ringkasan perubahannya.
2. **Test yang Dijalankan & Hasil Nyata:** Perintah yang dieksekusi, jumlah test lulus/gagal, dan durasi aktual.
3. **Keputusan Baru:** Daftar keputusan/ADR yang disepakati pada tugas ini (atau "tidak ada").
4. **Hal yang Belum Dikerjakan:** Daftar item di luar scope atau langkah yang sengaja ditunda (atau "tidak ada").
5. **Temuan, Penyimpangan, & Perbaikan Selama Pengerjaan:** Daftar bug/kendala/selisih dokumen yang ditemukan selama implementasi atau smoke test beserta perbaikan yang diterapkan, file & barisnya, serta nomor `LSN-XXX` (atau "tidak ada berdasarkan pemeriksaan <metode>").
6. **Evaluasi Kritis & Saran Terbaik per Poin:** Analisis best-practice, edge case, integritas data, keamanan, dan testability untuk tiap poin tugas.
7. **Aturan Baru yang Ditangkap:** Ringkasan entri baru untuk `SPEC.md` / `DECISIONS.md` / `AGENTS.md` / `LESSONS.md` (atau "tidak ada").
```

---

## 6. Format Standar ADR (`docs/DECISIONS.md`)

Setiap keputusan arsitektur, skema, atau perubahan spesifikasi bisnis yang telah disetujui pemilik proyek dicatat di akhir `docs/DECISIONS.md` dengan nomor urut berikutnya:

```markdown
## ADR-XXX: <Judul Singkat dan Spesifik>
- **Tanggal:** YYYY-MM-DD
- **Status:** Disetujui
- **Konteks:** <Masalah teknis, ambiguitas aturan bisnis, atau batasan sistem yang memicu keputusan>
- **Keputusan:**
  1. <Butir keputusan konkret dan terukur>
  2. <Kode error, status HTTP, constraint DB, atau rumus eksak>
- **Dampak:** <Konsekuensi pada kode, skema DB, dokumentasi, dan pengujian QA>
```

---

## 7. Format Standar Entri Track Record & Pembelajaran (`docs/LESSONS.md`)

Setiap temuan bug, kendala build/integrasi, koreksi pemilik proyek, konflik/celah dokumen, atau aturan cara kerja baru wajib dicatat di `docs/LESSONS.md` (dan diringkas pada tabel indeks di bagian atas `docs/LESSONS.md`) agar jejak rekayasa (*engineering track record*) proyek selalu transparan dan dapat diaudit:

```markdown
## LSN-XXX: <Judul Singkat Temuan & Solusi>
- **Tanggal:** YYYY-MM-DD
- **Fase / Konteks:** <Fase atau tahap pengujian tempat temuan muncul>
- **Temuan (Kejadian):** <Gejala, bug, selisih, atau masalah faktual yang ditemukan>
- **Akar Masalah:** <Mengapa bug, kendala teknis, atau kesalahan proses tersebut terjadi>
- **Perbaikan yang Diterapkan & Bukti Verifikasi:** <Perubahan konkret pada file/kode/dokumen beserta hasil perintah test/build/smoke yang membuktikan perbaikan tuntas>
- **Aturan Baru:** <Aturan kerja/teknis konkret yang ditambahkan atau ditegaskan>
- **Cara Mencegah:** <Langkah checklist atau test regresi praktis agar masalah tidak terulang di fase berikutnya>
```
