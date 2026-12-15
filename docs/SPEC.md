NUSABILL: SPESIFIKASI TERKUNCI (docs/SPEC.md)

Dokumen ini adalah sumber kebenaran bersama docs/DECISIONS.md. Jika kode, test, atau instruksi lain berbeda dari dokumen ini, ikuti dokumen ini dan laporkan perbedaannya. Jangan mengubah aturan tanpa persetujuan pemilik proyek dan pencatatan di docs/DECISIONS.md.

1. KONSTANTA
- Uang: integer rupiah. Persentase (diskon & fee): integer basis points (bps, 10000 = 100,00%, 70 = 0,70%). Waktu: UTC ISO 8601. ID: UUID.
- Password minimal 8 karakter, wajib huruf dan angka.
- Access token 15 menit. Refresh token 7 hari dan bisa dicabut (disimpan sebagai hash di DB).
- 5 login gagal berturut-turut mengunci akun 15 menit.
- Order PENDING_PAYMENT kedaluwarsa setelah 15 menit.
- Refund maksimal 7 hari sejak dibayar. Nominal refund adalah total order (subtotal - diskon; fee metode pembayaran tidak direfund). Batas approve refund oleh CS: Rp500.000 (dihitung dari nominal refund).
- Top-up minimal Rp10.000, maksimal Rp10.000.000 per transaksi, dan maksimal Rp20.000.000 per hari (UTC). Pelanggaran batas mengembalikan 422 PAYMENT_AMOUNT_OUT_OF_RANGE.
- Paginasi: page_size default 20, maksimal 100.

2. ROLE DAN HAK AKSES
- CUSTOMER: melihat dan mengelola data miliknya sendiri (profil, saldo, mutasi, order, invoice, refund) dan melihat katalog produk aktif. Tidak boleh melihat data customer lain dan tidak boleh approve atau reject refund.
- CS: mencari customer, melihat semua order, membuat order dan mengajukan refund atas nama customer, approve refund sampai Rp500.000, serta reject refund. Tidak boleh mengubah katalog, promo, atau user, dan tidak boleh menyetujui refund di atas batas.
- ADMIN: semua hak CS tanpa batas nominal refund, ditambah CRUD produk dan promo, kelola user, dan membaca audit log. Tidak boleh mengubah atau menghapus audit log. Tidak boleh menurunkan role dirinya sendiri.
- Tanpa token: 401 UNAUTHORIZED. Role tidak berhak: 403 FORBIDDEN. Resource milik customer lain: 404 NOT_FOUND.

3. STATE MACHINE ORDER
DRAFT -> PENDING_PAYMENT -> PAID -> PROCESSING -> COMPLETED
DRAFT atau PENDING_PAYMENT -> CANCELLED
PENDING_PAYMENT -> EXPIRED (otomatis setelah 15 menit)
PAID atau COMPLETED -> REFUND_REQUESTED -> REFUNDED atau REFUND_REJECTED
REFUNDED dan REFUND_REJECTED bersifat final (pengajuan refund baru pada order yang sudah REFUND_REJECTED atau REFUNDED ditolak dengan 409 INVALID_STATE_TRANSITION).
Transisi lain ditolak dengan 409 INVALID_STATE_TRANSITION. Semua transisi didefinisikan di satu tempat dalam bentuk tabel transisi eksplisit.

4. ATURAN BISNIS
BR-01 Saldo tidak boleh negatif, termasuk saat dua pembelian berjalan bersamaan (gunakan penguncian baris).
BR-02 Pembayaran idempotent: Idempotency-Key dan payload yang sama mengembalikan hasil yang sama tanpa memotong saldo lagi; key sama dengan payload berbeda mengembalikan 409 IDEMPOTENCY_CONFLICT.
BR-03 Promo kedaluwarsa, kuota habis, atau subtotal di bawah minimum belanja ditolak dengan kode error spesifik (PROMO_EXPIRED, PROMO_QUOTA_EXHAUSTED, PROMO_MIN_SPEND).
BR-04 Order PENDING_PAYMENT kedaluwarsa otomatis setelah 15 menit.
BR-05 Refund hanya untuk order PAID atau COMPLETED, maksimal 7 hari sejak dibayar, dan maksimal satu refund per order sepanjang siklus hidupnya (REFUND_REJECTED bersifat final). Nominal yang direfund adalah orders.total (subtotal - diskon; fee metode pembayaran tidak dikembalikan).
BR-06 CS hanya boleh approve refund dengan nominal refund sampai Rp500.000; di atas itu hanya ADMIN.
BR-07 Customer tidak bisa mengakses resource milik customer lain (hasilnya 404).
BR-08 Lima login gagal berturut-turut mengunci akun 15 menit; login berhasil mereset hitungan.
BR-09 Setiap perubahan saldo menghasilkan baris ledger dalam transaksi yang sama; jumlah ledger per wallet selalu sama dengan saldo.
BR-10 Aksi admin dan keputusan refund masuk audit log; audit log append-only.
BR-11 Satu event provider hanya diproses sekali (idempotent berdasarkan provider_event_id).
BR-12 Status attempt tidak boleh mundur: attempt PAID tidak kembali PENDING walau event lama datang belakangan.
BR-13 Webhook dengan signature tidak valid ditolak, dicatat di payment_events, dan tidak mengubah status apa pun.
BR-14 Nominal tidak cocok: kurang bayar (VA) tidak melunasi dan attempt tetap PENDING dengan nominal aktual dicatat; lebih bayar melunasi dan kelebihan dikreditkan ke saldo (ledger type ADJUSTMENT, ref_type PAYMENT_ATTEMPT).
BR-15 Pembayaran masuk setelah attempt atau order EXPIRED: dana dikreditkan ke saldo (ledger type ADJUSTMENT, ref_type PAYMENT_ATTEMPT), order tetap EXPIRED, kejadian dicatat di audit.
BR-16 Satu attempt aktif per order untuk metode asinkron. Attempt baru membatalkan yang lama, kecuali pada pembayaran terpisah.
BR-17 Minimum, maksimum, dan masa berlaku per metode diambil dari payment_method_config.
BR-18 Top-up: saldo dikredit hanya saat attempt TOPUP berstatus PAID, tepat satu kali sebesar nominal pokok top-up tanpa fee (amount - fee). Akumulasi top-up PAID per user dibatasi maksimal Rp20.000.000 per hari (UTC).
BR-19 Fee metode hanya dicatat pada payment_attempts (tidak ada kolom fee pada orders). Fee (flat rupiah atau persen dalam bps, dibulatkan ke bawah) ditambahkan ke tagihan attempt sehingga payment_attempts.amount = porsi pokok + fee, dan tidak mengubah subtotal, diskon, maupun orders.total.
BR-20 Pembayaran: order menjadi PAID bila jumlah porsi pokok (amount - fee) dari seluruh attempt PAID pada order tersebut sama dengan orders.total. Pada pembayaran terpisah, jika order EXPIRED sebelum lunas, attempt yang sudah PAID dikembalikan ke saldo (ledger type ADJUSTMENT, ref_type PAYMENT_ATTEMPT).
BR-21 Nominal refund sebesar orders.total (subtotal - diskon; fee metode tidak direfund) default dikembalikan ke saldo. Refund ke metode asal berjalan asinkron sebagai refund attempt dengan status sendiri.
BR-22 Rekonsiliasi sederhana: total attempt PAID per hari harus konsisten dengan total ledger terkait; selisih dilaporkan.
BR-23 Pelaku approve atau reject refund tidak boleh sama dengan pengaju refund.

5. PROMO
- PERCENT: value disimpan dalam integer basis points (1..10000, misal 1000 = 10,00%). Potongan = floor(subtotal x value / 10000), lalu dibatasi max_discount hanya bila max_discount ada (tidak null), dan tidak melebihi subtotal.
- FIXED: value dalam integer rupiah (> 0). Potongan = min(value, subtotal). Pembulatan selalu ke bawah.
- Satu promo per order dan hanya bisa dipasang/diganti sebelum order PAID. Menerapkan promo kedua sebelum order PAID langsung menggantikan promo pertama pada order.
- Kuota (used) baru dikonsumsi secara atomik saat order menjadi PAID, dan dikembalikan (decrement used) saat refund disetujui.
- Rumus tagihan pokok order: orders.total = subtotal - diskon. Fee metode pembayaran dihitung dan disimpan per payment_attempt (payment_attempts.amount = porsi pokok + fee).

6. PEMBAYARAN
- Jenis alur: INSTAN (saldo), VA, QRIS, REDIRECT (e-wallet), KARTU, GERAI, MANUAL. Nama metode dan channel adalah konfigurasi di payment_method_config.
- Status attempt: PENDING, AUTHORIZED, PAID, FAILED, EXPIRED, CANCELLED, REFUNDED.
- Pada payment_attempts: amount adalah total tagihan kotor attempt (porsi pokok + fee, CHECK amount > fee), fee adalah biaya metode, dan paid_amount (nullable) mencatat nominal aktual yang diterima. Order menjadi PAID bila jumlah (amount - fee) dari attempt PAID sama dengan orders.total.
- Satu order boleh punya banyak attempt. Semua event gateway disimpan di payment_events (termasuk amount nullable dari payload event).
- Gateway default adalah FakeGateway. Gateway nyata hanya adapter opsional.

7. KODE ERROR (kode: status HTTP)
VALIDATION_ERROR: 422
AUTH_INVALID_CREDENTIALS: 401
AUTH_LOCKED: 423
UNAUTHORIZED: 401
FORBIDDEN: 403
NOT_FOUND: 404
METHOD_NOT_ALLOWED: 405
CONFLICT: 409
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
SERVICE_UNAVAILABLE: 503
INTERNAL_ERROR: 500
Format error: {code, message, details}.
