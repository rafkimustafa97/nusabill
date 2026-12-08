NUSABILL: SPESIFIKASI TERKUNCI (docs/SPEC.md)

Dokumen ini adalah sumber kebenaran. Jika kode, test, atau instruksi lain berbeda dari dokumen ini, ikuti dokumen ini dan laporkan perbedaannya. Jangan mengubah aturan tanpa persetujuan pemilik proyek.

1. KONSTANTA
- Uang: integer rupiah. Waktu: UTC ISO 8601. ID: UUID.
- Password minimal 8 karakter, wajib huruf dan angka.
- Access token 15 menit. Refresh token 7 hari dan bisa dicabut.
- 5 login gagal berturut-turut mengunci akun 15 menit.
- Order PENDING_PAYMENT kedaluwarsa setelah 15 menit.
- Refund maksimal 7 hari sejak dibayar. Nominal refund adalah subtotal - diskon (fee metode pembayaran tidak direfund). Batas approve refund oleh CS: Rp500.000 (dihitung dari nominal refund).
- Top-up minimal Rp10.000, maksimal Rp10.000.000 per transaksi, dan maksimal Rp20.000.000 per hari (UTC). Pelanggaran batas mengembalikan 422 PAYMENT_AMOUNT_OUT_OF_RANGE.
- Paginasi: page_size default 20, maksimal 100.

2. ROLE DAN HAK AKSES
- CUSTOMER: melihat dan mengelola data miliknya sendiri (profil, saldo, mutasi, order, invoice, refund) dan melihat katalog produk aktif. Tidak boleh melihat data customer lain dan tidak boleh approve atau reject refund.
- CS: mencari customer, melihat semua order, membuat order dan mengajukan refund atas nama customer, approve atau reject refund sampai Rp500.000. Tidak boleh mengubah katalog, promo, atau user, dan tidak boleh menyetujui refund di atas batas.
- ADMIN: semua hak CS tanpa batas nominal refund, ditambah CRUD produk dan promo, kelola user, dan membaca audit log. Tidak boleh mengubah atau menghapus audit log. Tidak boleh menurunkan role dirinya sendiri.
- Tanpa token: 401 UNAUTHORIZED. Role tidak berhak: 403 FORBIDDEN. Resource milik customer lain: 404 NOT_FOUND.

3. STATE MACHINE ORDER
DRAFT -> PENDING_PAYMENT -> PAID -> PROCESSING -> COMPLETED
DRAFT atau PENDING_PAYMENT -> CANCELLED
PENDING_PAYMENT -> EXPIRED (otomatis setelah 15 menit)
PAID atau COMPLETED -> REFUND_REQUESTED -> REFUNDED atau REFUND_REJECTED
Transisi lain ditolak dengan 409 INVALID_STATE_TRANSITION. Semua transisi didefinisikan di satu tempat dalam bentuk tabel transisi eksplisit.

4. ATURAN BISNIS
BR-01 Saldo tidak boleh negatif, termasuk saat dua pembelian berjalan bersamaan (gunakan penguncian baris).
BR-02 Pembayaran idempotent: Idempotency-Key dan payload yang sama mengembalikan hasil yang sama tanpa memotong saldo lagi; key sama dengan payload berbeda mengembalikan 409 IDEMPOTENCY_CONFLICT.
BR-03 Promo kedaluwarsa, kuota habis, atau subtotal di bawah minimum belanja ditolak dengan kode error spesifik (PROMO_EXPIRED, PROMO_QUOTA_EXHAUSTED, PROMO_MIN_SPEND).
BR-04 Order PENDING_PAYMENT kedaluwarsa otomatis setelah 15 menit.
BR-05 Refund hanya untuk order PAID atau COMPLETED, maksimal 7 hari sejak dibayar, dan hanya satu refund aktif per order. Nominal yang direfund adalah subtotal - diskon (fee metode pembayaran tidak dikembalikan).
BR-06 CS hanya boleh approve refund dengan nominal refund sampai Rp500.000; di atas itu hanya ADMIN.
BR-07 Customer tidak bisa mengakses resource milik customer lain (hasilnya 404).
BR-08 Lima login gagal berturut-turut mengunci akun 15 menit; login berhasil mereset hitungan.
BR-09 Setiap perubahan saldo menghasilkan baris ledger dalam transaksi yang sama; jumlah ledger per wallet selalu sama dengan saldo.
BR-10 Aksi admin dan keputusan refund masuk audit log; audit log append-only.
BR-11 Satu event provider hanya diproses sekali (idempotent berdasarkan provider_event_id).
BR-12 Status attempt tidak boleh mundur: attempt PAID tidak kembali PENDING walau event lama datang belakangan.
BR-13 Webhook dengan signature tidak valid ditolak, dicatat di payment_events, dan tidak mengubah status apa pun.
BR-14 Nominal tidak cocok: kurang bayar (VA) tidak melunasi dan attempt tetap PENDING dengan selisih dicatat; lebih bayar melunasi dan kelebihan dikreditkan ke saldo (ledger ADJUSTMENT).
BR-15 Pembayaran masuk setelah attempt atau order EXPIRED: dana dikreditkan ke saldo, order tetap EXPIRED, kejadian dicatat di audit.
BR-16 Satu attempt aktif per order untuk metode asinkron. Attempt baru membatalkan yang lama, kecuali pada pembayaran terpisah.
BR-17 Minimum, maksimum, dan masa berlaku per metode diambil dari payment_method_config.
BR-18 Top-up: saldo dikredit hanya saat attempt TOPUP berstatus PAID, tepat satu kali (sebesar nominal top-up tanpa fee). Akumulasi top-up PAID per user dibatasi maksimal Rp20.000.000 per hari (UTC).
BR-19 Fee metode ditambahkan ke total bayar (flat atau persen, dibulatkan ke bawah) dan tidak mengubah subtotal maupun diskon.
BR-20 Pembayaran terpisah: order PAID bila jumlah attempt PAID sama dengan total. Jika order EXPIRED sebelum lunas, attempt yang sudah PAID dikembalikan ke saldo.
BR-21 Nominal refund sebesar subtotal - diskon (fee metode tidak direfund) default dikembalikan ke saldo. Refund ke metode asal berjalan asinkron sebagai refund attempt dengan status sendiri.
BR-22 Rekonsiliasi sederhana: total attempt PAID per hari harus sama dengan total ledger terkait; selisih dilaporkan.
BR-23 Pelaku approve atau reject refund tidak boleh sama dengan pengaju refund.

5. PROMO
- PERCENT: potongan = floor(subtotal x value / 100), dibatasi max_discount bila ada. FIXED: potongan = value, tidak melebihi subtotal. Pembulatan selalu ke bawah.
- Satu promo per order dan hanya bisa dipasang/diganti sebelum order PAID. Menerapkan promo kedua sebelum order PAID langsung menggantikan promo pertama pada order.
- Kuota (used) baru dikonsumsi secara atomik saat order menjadi PAID, dan dikembalikan (decrement used) saat refund disetujui.
- Total = subtotal - diskon + fee metode.

6. PEMBAYARAN
- Jenis alur: INSTAN (saldo), VA, QRIS, REDIRECT (e-wallet), KARTU, GERAI, MANUAL. Nama metode dan channel adalah konfigurasi di payment_method_config.
- Status attempt: PENDING, AUTHORIZED, PAID, FAILED, EXPIRED, CANCELLED, REFUNDED. Order menjadi PAID bila jumlah attempt PAID sama dengan total.
- Satu order boleh punya banyak attempt. Semua event gateway disimpan di payment_events.
- Gateway default adalah FakeGateway. Gateway nyata hanya adapter opsional.

7. KODE ERROR (kode: status HTTP)
VALIDATION_ERROR: 422
AUTH_INVALID_CREDENTIALS: 401
AUTH_LOCKED: 423
UNAUTHORIZED: 401
FORBIDDEN: 403
NOT_FOUND: 404
INSUFFICIENT_BALANCE: 409
PROMO_EXPIRED: 422
PROMO_QUOTA_EXHAUSTED: 422
PROMO_MIN_SPEND: 422
INVALID_STATE_TRANSITION: 409
IDEMPOTENCY_CONFLICT: 409
REFUND_WINDOW_EXPIRED: 422
REFUND_ALREADY_EXISTS: 409
REFUND_LIMIT_EXCEEDED: 403
PAYMENT_METHOD_INACTIVE: 422
PAYMENT_AMOUNT_OUT_OF_RANGE: 422
PAYMENT_ATTEMPT_NOT_PENDING: 409
WEBHOOK_SIGNATURE_INVALID: 401
Format error: {code, message, details}.
