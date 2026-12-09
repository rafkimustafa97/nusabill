# Wallet, Ledger, & Concurrency Rules (`docs/WALLET_RULES.md`)

Dokumen ini menjelaskan arsitektur integritas finansial NusaBill (Fase 4 / `ADR-008`), invariant ledger (`BR-01`, `BR-09`), penguncian baris `SELECT ... FOR UPDATE`, batas top-up (`BR-18`), serta endpoint verifikasi `GET /test/invariants`.

---

## 1. Dua Invariant Emas Wallet (`BR-01` & `BR-09`)

Di NusaBill, tidak ada satu pun operasi bisnis yang boleh mengubah kolom `wallets.balance` secara langsung tanpa menyisipkan baris `wallet_ledger` dalam **satu transaksi database yang sama**:

1. **`BR-01` (Non-Negative Balance):** `wallets.balance >= 0` pada setiap titik waktu, baik dijaga oleh pengecekan di bawah `SELECT ... FOR UPDATE` maupun oleh constraint PostgreSQL `ck_wallets_balance_non_negative`.
2. **`BR-09` (Ledger Sum Equality):** Untuk setiap `wallet_id`, selalu berlaku:
   $$\text{wallets.balance} = \sum \text{wallet\_ledger.amount}$$
   *(di mana `wallet_ledger` dilindungi trigger PostgreSQL `trg_wallet_ledger_immutable` yang menolak seluruh `UPDATE` dan `DELETE`).*

---

## 2. Kontrak Endpoint Wallet & Test Invariants

| Method & Path | Proteksi | Fungsi | Sukses | Error yang Mungkin (`code`: HTTP) |
| --- | --- | --- | --- | --- |
| `GET /me/wallet` | JWT `CUSTOMER` | Mengembalikan saldo terkini `{id, user_id, balance, created_at, updated_at}` | `200 OK` | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403` untuk `CS`/`ADMIN` atau akun `SUSPENDED`) |
| `GET /me/ledger` | JWT `CUSTOMER` | Mutasi ledger berpaginasi (`page>=1`, `page_size 1..100`, opsional `type`), urutan `created_at DESC, id DESC` | `200 OK` | `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403`), `VALIDATION_ERROR` (`422`) |
| `POST /wallet/topup` | JWT `CUSTOMER` (+ opsional `Idempotency-Key`) | Stub top-up instan Fase 4: membuat `payment_attempts` (`TOPUP`, `FAKE`, `VA`/`FAKE_INSTANT_TOPUP`, `PAID`) + kredit `wallets` + baris `wallet_ledger` (`TOPUP`) secara atomik | `200 OK` | `PAYMENT_AMOUNT_OUT_OF_RANGE` (`422` di luar `Rp10.000..Rp10.000.000` atau melebihi `Rp20.000.000`/hari UTC), `IDEMPOTENCY_CONFLICT` (`409` key sama dengan nominal beda), `VALIDATION_ERROR` (`422` tipe bukan integer), `UNAUTHORIZED` (`401`), `FORBIDDEN` (`403`) |
| `GET /test/invariants` | `APP_ENV != production` **DAN** header `X-Test-Secret` valid | Memeriksa seluruh baris `wallets` terhadap `SUM(wallet_ledger.amount)` dan `balance >= 0` | `200 OK` `{ok, checked_wallets, violations}` | `NOT_FOUND` (`404` bila `APP_ENV == production` atau `X-Test-Secret` hilang/salah) |

---

## 3. Kenapa `SELECT ... FOR UPDATE` Wajib Dibutuhkan? (Ilustrasi Race Condition)

Pada isolation level default PostgreSQL (**`READ COMMITTED`**), `SELECT` biasa hanya membaca *snapshot* data yang sudah ter-commit pada detik query itu dieksekusi dan **tidak menahan transaksi paralel lain** untuk membaca saldo lama yang sama.

### Apa yang Terjadi TANPA `SELECT ... FOR UPDATE`? (Contoh Angka)

Misalkan saldo awal Budi = **`Rp50.000`**, lalu Budi mengirim **2 request pembelian paralel** (`Tx A` dan `Tx B`), masing-masing mendebit **`Rp40.000`**:

| Waktu | Transaksi A (Debit Rp40.000) | Transaksi B (Debit Rp40.000) | Saldo di DB |
| --- | --- | --- | --- |
| `t1` | `SELECT balance FROM wallets` -> baca **`50.000`** | `SELECT balance FROM wallets` -> baca **`50.000`** | `50.000` |
| `t2` | Cek Python `50.000 >= 40.000` -> **LOLOS!** | Cek Python `50.000 >= 40.000` -> **LOLOS!** | `50.000` |
| `t3` | `UPDATE wallets SET balance = 10.000` + `INSERT ledger (-40.000)` + `COMMIT` | *(Masih menghitung di memori Python: `50.000 - 40.000 = 10.000`)* | `10.000` |
| `t4` | *(Selesai sukses)* | **Kasus 1 (Lost Update ORM):** `UPDATE wallets SET balance = 10.000` + `INSERT ledger (-40.000)` + `COMMIT`! | **`balance = 10.000`**, padahal `SUM(ledger) = 50.000 - 40.000 - 40.000 = -30.000`! (**Invariant `BR-09` HANCUR & kebobolan Rp40.000!**) |
| `t4'` | *(Alternatif SQL `balance = balance - 40000`)* | **Kasus 2:** Saldo menjadi `10.000 - 40.000 = -30.000` -> meledak `500 IntegrityError` dari `ck_wallets_balance_non_negative` (bukan `409 INSUFFICIENT_BALANCE` yang bersih!). | Crash `500` |

### Apa yang Terjadi DENGAN `SELECT ... FOR UPDATE` (`lock_user_wallet`)?

| Waktu | Transaksi A (Debit Rp40.000) | Transaksi B (Debit Rp40.000) | Saldo di DB |
| --- | --- | --- | --- |
| `t1` | `SELECT ... FROM wallets WHERE user_id = ... FOR UPDATE` -> **Memegang Row Lock**, baca **`50.000`** | `SELECT ... FROM wallets WHERE user_id = ... FOR UPDATE` -> **DITAHAN (BLOCKED) oleh PostgreSQL** menunggu `Tx A` selesai! | `50.000` |
| `t2` | Cek `50.000 >= 40.000` -> Lolos, set `balance = 10.000`, insert `ledger (-40.000)`, **`COMMIT`** (melepas lock) | *(Masih menunggu lock dilepas)* | `10.000` |
| `t3` | Mengembalikan sukses | Lock diperoleh, PostgreSQL membaca ulang baris terbaru **`balance = 10.000`**! Cek `10.000 < 40.000` -> **DITOLAK bersih dengan `409 INSUFFICIENT_BALANCE`** (`ROLLBACK`). | **`10.000`** (`SUM(ledger) == 10.000`, invariant 100% utuh!) |

*(Prinsip `lock_user_wallet` yang sama juga dipakai pada `POST /wallet/topup` sehingga dua request top-up paralel masing-masing `Rp15.000.000` tidak bisa menembus batas akumulasi harian `Rp20.000.000` UTC!).*
