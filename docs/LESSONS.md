# Engineering Lessons & Rule Capture Log (`docs/LESSONS.md`)

Dokumen ini mencatat seluruh pembelajaran operasional, koreksi dari pemilik proyek, temuan ambiguitas/selisih dokumen, serta aturan pencegahan konkret agar kesalahan yang sama tidak pernah terulang lintas sesi dan lintas fase pembangunan NusaBill.

---

## LSN-001: Penambahan Endpoint di Luar Scope Fase Tanpa Persetujuan di Awal (`GET /refunds/{id}`)
- **Tanggal:** 2026-12-14
- **Kejadian:** Pada implementasi Fase 8 (Invoice dan Refund), agent menambahkan endpoint detail satuan `GET /refunds/{refund_id}` di `backend/app/api/refunds.py` tanpa mengusulkan dan meminta persetujuan pemilik proyek terlebih dahulu pada rencana awal Fase 8 (baru disetujui dan dicatat di `ADR-012` saat audit retrospektif).
- **Akar Masalah:** Agent mencampuradukkan inisiatif "melengkapi pola REST (`GET /resource/{id}`)" dengan scope yang sudah disetujui, sehingga langsung mengeksekusi tambahan endpoint alih-alih mengajukannya sebagai usulan.
- **Aturan Baru:** Ditegaskan pada `AGENTS.md` Konvensi Wajib & Cara Kerja #1: *"Jangan menambah fitur, endpoint, kolom, tabel, atau dependensi di luar scope fase tanpa persetujuan saya (mengusulkan boleh, mengeksekusi tidak)."*
- **Cara Mencegah:** Pada Checklist Awal Fase (`docs/WORKFLOW.md` Bagian 2), bandingkan daftar endpoint rencana satu per satu terhadap spesifikasi fase; setiap endpoint/filter tambahan wajib dipisahkan ke bagian **"Usulan Opsional (Menunggu Persetujuan)"** dan tidak boleh ditulis sebelum disetujui eksplisit.

---

## LSN-002: Melompat Menulis Kode Fase Baru Tanpa Ringkasan Ulang, Pemetaan BR/ADR, & Klarifikasi Ambiguitas
- **Tanggal:** 2026-12-14
- **Kejadian:** Saat pemilik proyek mengirim perintah `"lanjutkan fase 9"` pada sesi lanjutan, agent langsung memulihkan direktori dan menulis kode Fase 9 tanpa menampilkan ulang rencana final + evaluasi kritis per poin di sesi tersebut, serta memutuskan sendiri 3 perilaku detail (*no-op* `PATCH` terhadap `audit_logs`, reset lockout saat re-aktivasi `SUSPENDED -> ACTIVE`, dan filter opsional `q`/`entity_type`/`entity_id`) tanpa bertanya lebih dulu.
- **Akar Masalah:** Agent menganggap ringkasan rencana pada akhir sesi sebelumnya sudah menggantikan protokol awal fase, dan mengambil asumsi "default yang tampak wajar" secara diam-diam saat menulis service.
- **Aturan Baru:** Ditegaskan pada `AGENTS.md` Cara Kerja #1, #4, dan #7: wajib membaca dokumen acuan, menyebut `BR`/`ADR` relevan, menampilkan evaluasi kritis untuk **setiap poin** fase tepat saat diminta mulai fase baru, serta berhenti menanyakan setiap ambiguitas sebelum menulis kode.
- **Cara Mencegah:** Sebelum memanggil `write_file`/`edit_file` pertama pada fase baru, periksa bahwa pesan persetujuan rencana dan seluruh jawaban ambiguitas dari pemilik proyek sudah ada secara eksplisit untuk fase tersebut.

---

## LSN-003: Melaporkan Daftar Masalah/Ambiguitas Tanpa Evaluasi Kritis & Rekomendasi Terbaik
- **Tanggal:** 2026-12-14
- **Kejadian:** Saat melaporkan 5 temuan audit silang Fase 1–9 dan 3 detail ambiguitas Fase 9, agent awalnya hanya menyajikan daftar masalah dan pertanyaan netral ("dipertahankan atau dihapus?") tanpa memberikan evaluasi kritis maupun rekomendasi keputusan terbaik untuk masing-masing butir, sehingga dikoreksi oleh pemilik proyek.
- **Akar Masalah:** Agent berhenti pada tahap *issue reporting* dan menyerahkan beban analisis trade-off kepada pemilik proyek, melanggar semangat peran senior engineer di `AGENTS.md` Poin 7.
- **Aturan Baru:** Ditegaskan pada `AGENTS.md` Cara Kerja #4: *"Jika ada ambiguitas pada aturan bisnis, TANYA saya, jangan menebak: berhenti, sebutkan ambiguitasnya, beri 2-3 opsi dengan evaluasi kritis dan rekomendasi terbaikmu, lalu minta keputusan."*
- **Cara Mencegah:** Dilarang mengajukan pertanyaan keputusan bisnis atau melaporkan temuan audit tanpa menyertakan minimal 2 opsi beserta analisis dampak (integritas data, keamanan, konsistensi kontrak API, *testability* QA) dan 1 rekomendasi eksplisit.

---

## LSN-004: Perubahan `docs/SPEC.md` Wajib Memiliki Jejak ADR Eksplisit & Larangan Klaim Absolut Tanpa Bukti Output
- **Tanggal:** 2026-12-14
- **Kejadian:** Saat menyelaraskan redaksi kalimat wewenang CS pada `docs/SPEC.md` Baris 17 atas persetujuan pemilik proyek, perubahan tersebut hanya ditautkan ke `ADR-012` lama tanpa membuat ADR baru yang mencatat revisi teks `SPEC.md`, serta laporan sempat memakai frasa absolut *"0 selisih spesifikasi"* tanpa merinci metode verifikasi per klausul.
- **Akar Masalah:** Agent memperlakukan penyelarasan kalimat `docs/SPEC.md` seperti suntingan dokumentasi biasa dan merangkum hasil audit dengan bahasa kualitatif absolut.
- **Aturan Baru:** Ditegaskan pada `AGENTS.md` Cara Kerja #5 dan #8: `docs/SPEC.md` hanya boleh diubah atas persetujuan eksplisit di percakapan saat ini dan wajib dicatat sebagai ADR baru di `docs/DECISIONS.md`; serta dilarang menulis klaim absolut (*"sempurna"*, *"0 selisih"*, *"100%"*) tanpa bukti perintah dan output pemeriksaan yang nyata.
- **Cara Mencegah:** Setiap kali menyentuh `docs/SPEC.md`, buat entri `ADR-XXX` baru pada giliran yang sama; setiap laporan pemeriksaan wajib mencantumkan metode, perintah yang dijalankan, output angka faktual, dan daftar baris yang diperiksa.
