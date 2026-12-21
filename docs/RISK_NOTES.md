# Catatan Risiko Teknis Pengembang (RISK_NOTES) — NusaBill (Tahap A)

Dokumen ini merangkum masukan teknis dari sisi pengembang mengenai area kode, transaksi database, perhitungan finansial, dan batas integrasi yang secara struktural memiliki kompleksitas atau potensi kegagalan paling sensitif di NusaBill.

> **Batasan Dokumen:** Sesuai protokol serah-terima Fase 14, dokumen ini **hanya memberikan konteks risiko teknis dari perspektif implementasi** dan sengaja **tidak menetapkan peringkat prioritas pengujian (P0/P1/P2)** maupun daftar test case — penentuan prioritas dan strategi uji merupakan wewenang penuh QA Engineer pada Tahap B.

---

## 1. Konkurensi Transaksi Finansial & Urutan Penguncian Baris (`FOR UPDATE`)

- **Konteks Implementasi:**
  - Mutasi saldo (`wallet_service.py`), finalisasi pembayaran (`payment_service.py`), pemakaian kuota promo (`promo_service.py`), dan persetujuan refund (`refund_service.py`) mengandalkan row-level lock PostgreSQL (`SELECT ... FOR UPDATE`) dalam satu transaksi DB.
  - Saat sebuah order berpromo dibayar, transaksi memegang beberapa kunci baris secara berurutan (`orders` -> `payment_attempts` -> `promos` -> `wallets`), lalu menyisipkan baris ke `wallet_ledger`, `invoices`, dan `audit_logs`.
- **Titik Sensitif:**
  - Dua permintaan pembayaran atau top-up/debit paralel pada wallet yang sama berpotensi memicu *lost update* atau saldo tidak sinkron dengan `SUM(wallet_ledger.amount)` bila penguncian baris dilewati (sebagaimana disimulasikan saat flag `BUG_DOUBLE_SPEND_WITHOUT_LOCK` aktif).
  - Balapan kuota terakhir promo (mis. `FLASH50` dengan `max_uses = 2` diperebutkan oleh `> 2` pembayaran simultan): validasi awal saat `apply-promo` dan `submit` bersifat *optimistic check*, sedangkan gerbang penentu sebenarnya adalah penguncian baris `promos` saat transisi ke `PAID`.
  - Urutan pengambilan lock antar endpoint yang bersinggungan (mis. `POST /orders/{id}/cancel` yang berpacu dengan `POST /payments/callback` pada order yang sama) sensitif terhadap *race condition* status akhir order vs status `payment_attempts`.

## 2. Aritmetika Integer Rupiah, Pembulatan `bps`, & Kasus `order.total == 0`

- **Konteks Implementasi:**
  - Perhitungan diskon persen memakai pembagian integer `floor` (`(subtotal * value) // 10_000`), dibatasi `max_discount`, dan diklem agar tidak melebihi `subtotal`.
- **Titik Sensitif:**
  - Nilai `subtotal` yang tidak habis dibagi `10.000` (atau kombinasi `bps` ganjil) menghasilkan sisa pecahan Rupiah yang sensitif terhadap perbedaan antara pembulatan `floor` vs `round`/`ceil` (area yang disasar `BUG_PROMO_ROUNDING_CEIL`).
  - **Jalur Khusus Order Gratis (`total == 0`):** Jika promo `FIXED` bernilai `>= subtotal` atau promo `PERCENT` bernilai `10000` bps (`100%`) tanpa plafon `max_discount`, maka `order.total` menjadi `0`. Pada jalur ini:
    1. Pembayaran tetap menerbitkan `invoices` (`total = 0`) dan menaikkan `promos.used_count`, **tetapi tidak menulis baris `wallet_ledger`** karena constraint `ck_wallet_ledger_amount_non_zero (amount <> 0)` melarang mutasi Rp 0.
    2. Pengajuan refund pada order `total == 0` ditolak (`409 INVALID_STATE_TRANSITION`) karena `ck_refunds_amount_positive (amount > 0)`.

## 3. Idempotensi Lintas Tiga Endpoint & Penanganan Webhook Asinkron

- **Konteks Implementasi:**
  - NusaBill menerapkan idempotensi dengan kontrak header yang berbeda di tiga titik: **opsional** pada `POST /wallet/topup` (cakupan per `wallet_id`) dan `POST /orders` (cakupan per `customer_id`), serta **wajib** pada `POST /orders/{id}/pay` (unik global pada `payment_attempts.idempotency_key`).
  - Selain itu, `POST /payments/callback` menduplikasi event berdasarkan `payment_events.event_id` serta status `payment_attempts`.
- **Titik Sensitif:**
  - Penggunaan ulang `Idempotency-Key` yang sama dengan payload berbeda (nominal top-up berbeda, daftar item order berbeda, atau `order_id` pembayaran berbeda) harus dibedakan secara tegas dari retry jaringan yang sah (`409 IDEMPOTENCY_CONFLICT` vs replay `200`/`201`).
  - Pada mode gateway `TIMEOUT` atau `DELAYED`, `POST /orders/{id}/pay` mengembalikan `200 OK` sementara status order masih `PENDING_PAYMENT` dan saldo belum terpotong. Jika sebelum callback `PAID` datang terjadi perubahan eksternal (mis. saldo pelanggan dipakai untuk order lain hingga kurang, kuota promo habis oleh order lain, atau order dibatalkan), finalisasi di dalam `POST /payments/callback` harus menangani kegagalan pasca-inisiasi tanpa meninggalkan invoice yatim atau debit tanpa status `PAID`.
  - Verifikasi HMAC-SHA256 pada `POST /payments/callback` dihitung atas **raw request bytes** (`await request.body()`), sehingga perbedaan serialisasi spasi/urutan key JSON antara pengirim dan penghitung signature akan langsung menggagalkan verifikasi (`401 WEBHOOK_SIGNATURE_INVALID`).

## 4. Batas Waktu Inklusif vs Eksklusif & Interaksi Jam Virtual (`ClockService`)

- **Konteks Implementasi:**
  - Tiga aturan waktu bisnis memiliki operator perbandingan batas yang tidak seragam di `SPEC.md`:
    1. **Periode Promo (`BR-11`):** Inklusif di kedua ujung (`valid_from <= now <= valid_until`).
    2. **Kedaluwarsa Pembayaran Order (`BR-08`):** Tepat pada `now == expires_at` (`submitted_at + 30 menit`), order sudah dianggap **kedaluwarsa** (`expires_at <= now` -> `409 ORDER_EXPIRED`).
    3. **Jendela Pengajuan Refund (`BR-19`):** Tepat pada `now - paid_at == 7 hari` (`604.800` detik), pengajuan refund **masih sah** (inklusif `<= 7 hari`; ditolak hanya bila `> 7 hari`).
    4. **Batas Akumulasi Top-Up Harian (`BR-04`):** Direset berdasarkan pergantian hari kalender UTC (`00:00:00Z`), bukan jendela bergulir (*rolling 24 hours*).
- **Titik Sensitif:**
  - Kesalahan satu detik atau operator `<` vs `<=` (*off-by-one*) di tepat titik batas hanya terlihat bila waktu dikontrol secara presisi (mis. via `POST /test/clock`).

## 5. Pemisahan Peran (RBAC), Anti-IDOR (`BR-07`), & Segregation of Duties (`BR-23`)

- **Konteks Implementasi:**
  - Sistem membedakan respons penolakan antara pelanggaran akses koleksi (`403 FORBIDDEN` saat `CUSTOMER` mengirim `?customer_id=<orang_lain>`) dan pelanggaran akses entitas by-ID (`404 NOT_FOUND` saat `CUSTOMER` mengakses `/orders/{id}` atau `/refunds/{id}` milik pelanggan lain).
  - Pada modul refund, hak akses dipengaruhi oleh **tiga dimensi sekaligus**: role pemanggil (`CS` vs `ADMIN`), nominal refund (`<= Rp 500.000` vs `> Rp 500.000` hanya pada `/approve`, tidak pada `/reject`), dan identitas pengaju (`decided_by != requested_by` baik untuk `CS` maupun `ADMIN`).
- **Titik Sensitif:**
  - Skenario ketika staf `CS` atau bahkan `ADMIN` membuat pengajuan refund atas nama pelanggan (`POST /orders/{id}/refund`), lalu staf yang sama mencoba menyetujui atau menolaknya sendiri: secara role ia berhak membuka halaman `/cs/refunds`, tetapi `BR-23` wajib menolak aksi keputusannya (`403 FORBIDDEN`).
  - Di sisi frontend BFF Next.js (`/api/proxy/[...path]` dan `RoleGuard`), kegagalan sinkronisasi state cookie saat rotasi refresh token atau transisi logout/login antar-role pada browser yang sama pernah memicu isu redirect lintas-role (`LSN-005`), sehingga alur pergantian akun berurutan (`ADMIN -> Logout -> CUSTOMER`) merupakan titik integrasi BFF yang sensitif.

## 6. Perbedaan Topologi Deployment Lokal vs Cloud Hosted (`Supabase` / `Render` / `Vercel`)

- **Konteks Implementasi:**
  - Di Docker Compose lokal, backend berbicara langsung ke container PostgreSQL 16 pada koneksi standar, dan BFF Next.js memanggil backend melalui jaringan internal Docker (`BACKEND_INTERNAL_URL=http://backend:8000`).
  - Pada profil hosted gratis (`APP_ENV=demo` atau `production`), backend dapat terhubung melalui transaction pooler PgBouncer/Supabase (`:6543` dengan `statement_cache_size=0` / `prepare_threshold=None`) sementara Alembic memakai direct connection (`:5432`), dan seluruh `/test/*` serta `BUG_*` dimatikan paksa oleh `NON_TEST_HOOK_ENVS`.
- **Titik Sensitif:**
  - Perbedaan latency cold-start container gratis, pembatasan CORS (`CORS_ORIGINS`), atribut cookie `Secure` saat berjalan di balik HTTPS proxy, serta ketiadaan `/test/*` pada `APP_ENV=demo` membedakan perilaku operasional lingkungan demo publik dari lingkungan uji lokal/CI (`APP_ENV=test|ci`).
