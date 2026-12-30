# Catatan Risiko Teknis Pengembang (`docs/RISK_NOTES.md`)

Dokumen ini merangkum masukan teknis dari perspektif implementasi mengenai titik kode, penguncian transaksi database, aritmetika integer, serta batas waktu dan otorisasi yang paling sensitif di NusaBill. *(Penentuan peringkat prioritas `P0`–`P3` dan strategi cakupan uji ditetapkan di [`docs/TEST_STRATEGY.md`](./TEST_STRATEGY.md)).*

---

## 1. Konkurensi Saldo, Kuota Promo, & Hierarki Row-Lock (`Order -> Attempt/Refund -> Promo -> Wallet`)

- **Konteks Kode:**
  - Mutasi finansial mengandalkan `SELECT ... FOR UPDATE` dengan urutan searah `Order -> PaymentAttempt / Refund -> Promo -> Wallet` (`IMP-11`) untuk mencegah *deadlock* dan *lost update*.
- **Titik Sensitif:**
  - Balapan dua atau lebih pembayaran paralel pada akun `CUSTOMER` yang saldonya hanya cukup untuk satu pesanan (`BR-01`, `BR-09`; disimulasikan oleh `BUG_NEGATIVE_BALANCE`).
  - Balapan beberapa order `PENDING_PAYMENT` yang sama-sama sudah memasang promo berkuota sisa tipis lalu menembak `POST /orders/{id}/pay` bersamaan (`ck_promos_used_within_quota`).
  - Klik ganda paralel pada `POST /orders/{id}/pay`, `POST /wallet/topup`, `POST /orders/{id}/refund`, atau `POST /refunds/{id}/approve` yang menguji kerja sama antara row lock dan constraint `UNIQUE` PostgreSQL tanpa pernah melempar `500 INTERNAL_ERROR`.
  - Penomoran faktur `NB-YYYYMM-XXXXXX` di bawah pembayaran paralel dalam bulan UTC yang sama (dijaga oleh `pg_advisory_xact_lock`).

## 2. Aritmetika Diskon `bps` Pembulatan `floor`, Order Gratis `Rp0`, & Pengembalian Kuota Refund

- **Konteks Kode:**
  - Diskon `PERCENT` memakai pembagian integer ke bawah `(subtotal * value) // 10000` (`SPEC.md` §5, disasar `BUG_WRONG_ROUNDING`), dibatasi `max_discount` bila tidak null, dan tidak melebihi `subtotal`.
- **Titik Sensitif:**
  - Kombinasi `subtotal × value` yang tidak habis dibagi `10000` (sisa pecahan `.01` s/d `.99` Rupiah).
  - **Jalur Khusus `orders.total == 0` (`IMP-09`):** Ketika diskon sama dengan `subtotal`, `POST /orders/{id}/pay` tetap melunasi order ke `PAID`, menaikkan `promos.used += 1`, dan menerbitkan `Invoice` `Rp0`, **tanpa** membuat baris `payment_attempts` atau `wallet_ledger` (karena `ck_payment_attempts_amount_gt_fee` dan `ck_wallet_ledger_type_amount_sign` melarang nominal `0`), serta menolak pengajuan refund atas order `Rp0` (`422 VALIDATION_ERROR`).
  - **Siklus Kuota Promo Saat Refund (`IMP-10`):** `promos.used` dikurangi `1` saat refund `APPROVED`, tetapi **tidak** dikurangi saat refund `REJECTED` atau saat promo diganti/dihapus sebelum `PAID`.

## 3. Idempotensi Fingerprint Payload, Webhook HMAC Forensik, & Penyelesaian Asinkron (`delayed-callback`)

- **Konteks Kode:**
  - `BR-02` mencocokkan `(user_id, idempotency_key)` sekaligus fingerprint kanonis payload (`order_id` + `note` pada `/pay`, `amount` pada `/topup`, komposisi item pada `/orders`).
  - Pada `POST /payments/callback`, signature HMAC-SHA256 dihitung atas `raw_body`; bila gagal (`401 WEBHOOK_SIGNATURE_INVALID`), baris `payment_events(signature_valid=false)` **tetap wajib di-commit** secara forensik (`BR-13`).
- **Titik Sensitif:**
  - Perbedaan perilaku retry key sama dengan payload identik (`200` idempoten tanpa debit kedua; disasar `BUG_DOUBLE_CHARGE`) vs key sama dengan `note`/`order_id` berbeda (`409 IDEMPOTENCY_CONFLICT`) vs key baru pada order yang masih punya attempt `PENDING` (`BR-16`: attempt `PENDING` lama otomatis dibatalkan ke `CANCELLED`).
  - Pada mode `delayed-callback`, kondisi dapat berubah di antara inisiasi `PENDING` dan kedatangan webhook `PAID`: saldo pelanggan terpakai untuk order lain (`INSUFFICIENT_BALANCE`), kuota promo habis, atau order sudah telanjur `CANCELLED`/`EXPIRED` (`BR-15`: mencatat `AuditLog(LATE_CALLBACK_ON_EXPIRED_ORDER)` tanpa melunasi order).
  - Kedatangan event webhook duplikat (`provider_event_id` sama -> `duplicate: true`, `BR-11`) atau event basi berstatus `PENDING`/`FAILED` setelah attempt `PAID` (`IGNORED_TERMINAL_PAID`, `BR-12`).

## 4. Lima Batas Waktu Berbeda Operator (`<` vs `<=`) & Efek Geser `/test/clock` terhadap JWT

- **Konteks Kode:**
  1. **Lockout Login `5x` Gagal (`BR-08`):** Terkunci selama `clock.now() < locked_until` (`15 menit` / `900s` -> `423 AUTH_LOCKED`); tepat pada `now >= locked_until` kunci terbuka kembali.
  2. **Kedaluwarsa Order `PENDING_PAYMENT` (`BR-04`):** Sah dibayar/dibatalkan hanya saat `clock.now() < expires_at` (`899s`); tepat pada `clock.now() >= expires_at` (`900s` / `15 menit`) order berubah ke `EXPIRED` dan aksi ditolak `409 INVALID_STATE_TRANSITION`.
  3. **Masa Berlaku Promo (`BR-03`):** Inklusif di kedua batas (`valid_from <= clock.now() <= valid_to`; di luar itu `422 PROMO_EXPIRED`, disasar `BUG_PROMO_EXPIRED_OK`).
  4. **Jendela Pengajuan Refund (`BR-05`):** Inklusif `clock.now() - paid_at <= 7 hari` (`604.800` detik masih `201`; `604.801` detik ditolak `422 REFUND_WINDOW_EXPIRED`).
  5. **Akumulasi Top-Up Harian (`BR-18`):** Dibatasi `Rp20.000.000` per **hari kalender UTC** (`00:00:00Z`..`23:59:59Z`), bukan *rolling 24 jam*.
- **Titik Sensitif:**
  - Karena JWT Access Token juga berumur `15 menit` (`900` detik) terhadap `clock.now()`, setiap skenario uji yang memajukan `/test/clock` sejauh `>= 900` detik harus memperbarui token (`refresh` atau `login` ulang) sebelum memanggil endpoint terautentikasi.

## 5. Isolasi Anti-IDOR (`404` vs `403`), Plafon Refund CS (`BR-06`), & Segregation of Duties (`BR-23`)

- **Konteks Kode:**
  - `CUSTOMER` yang mengakses resource satuan milik orang lain menerima `404 NOT_FOUND` (`BR-07`, disasar `BUG_IDOR_ORDER`), namun saat memfilter query koleksi `?customer_id=<orang_lain>` menerima `403 FORBIDDEN`.
  - Keputusan refund memadukan plafon `CS <= Rp500.000` khusus pada `approve` (`403 REFUND_LIMIT_EXCEEDED` bila `> Rp500.000`, disasar `BUG_CS_REFUND_LIMIT`; sedangkan `reject` oleh `CS` tidak dibatasi nominal) dan larangan `decided_by == requested_by` (`403 FORBIDDEN`, `BR-23`) yang berlaku bagi **`CS` maupun `ADMIN`**.
  - Di lapisan BFF Next.js, pergantian sesi berurutan dalam satu tab browser (`Admin/CS -> Logout -> Login Customer`) sensitif terhadap kebocoran parameter redirect `?next=` (`LSN-005`).

## 6. Performa Query Katalog, Deteksi Replay Refresh Token, & Hardening `APP_ENV`

- **Titik Sensitif:**
  - Query `GET /products` bergantung pada indeks komposit `ix_products_category_active` dan bebas N+1 query (disasar `BUG_SLOW_CATALOG` yang terukur lewat threshold `p95` `k6`).
  - Pengiriman ulang refresh token yang sudah dirotasi (`replaced_by_id != null`) memicu pencabutan darurat seluruh sesi user (`IMP-03`).
  - Pada `APP_ENV in {"production", "demo"}`, seluruh `/test/*` wajib mengembalikan `404 NOT_FOUND` dan seluruh flag `BUG_*` wajib terkunci `False` (`ADR-018`).
