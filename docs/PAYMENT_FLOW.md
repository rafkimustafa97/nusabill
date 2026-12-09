# Fake Payment Gateway, Idempotency, & Callback Flow (`docs/PAYMENT_FLOW.md`)

Dokumen ini menjelaskan cara kerja Fake Payment Gateway NusaBill (Fase 7 / `ADR-011`), aturan idempotency pembayaran (`BR-02`), ke-4 mode simulasi (`success`, `fail`, `timeout`, `delayed-callback`), verifikasi signature HMAC-SHA256 (`BR-13`), serta deduplikasi & perlindungan urutan event callback (`BR-11`, `BR-12`, `BR-16`).

---

## 1. Kontrak Endpoint Pembayaran & Simulasi

| Method & Path | Proteksi | Header / Body Kunci | Fungsi & Perilaku | Error (`code`: HTTP) |
| --- | --- | --- | --- | --- |
| `POST /orders/{id}/pay` | JWT (`CUSTOMER` pemilik, `CS`, `ADMIN`) | **Wajib** header `Idempotency-Key` (`1..128` karakter) + body JSON opsional `{"note": "..."}` | Mengeksekusi percobaan pembayaran sesuai mode Fake Gateway aktif; mencatat `payment_attempts` & `payment_events`. | `VALIDATION_ERROR` (`422` tanpa `Idempotency-Key`), `IDEMPOTENCY_CONFLICT` (`409` key sama dengan `order_id`/`note` beda), `INSUFFICIENT_BALANCE` (`409`), `INVALID_STATE_TRANSITION` (`409`), `NOT_FOUND` (`404` **BR-07**) |
| `POST /payments/callback` | Signature HMAC (`X-Webhook-Signature`) | Body `{provider_event_id, attempt_id?, provider_ref?, event_type, status, amount?}` | Menerima callback asinkron gateway palsu, menyimpan `payment_events` secara forensik, dan menyelesaikan attempt `PENDING`. | `WEBHOOK_SIGNATURE_INVALID` (`401` tetap tercatat di `payment_events`), `VALIDATION_ERROR` (`422`) |
| `POST /test/payment-mode` | `APP_ENV != production` + `X-Test-Secret` | Body `{"mode": "success" \| "fail" \| "timeout" \| "delayed-callback"}` | Mengatur perilaku Fake Gateway secara deterministik untuk test automation. | `NOT_FOUND` (`404` tanpa secret valid atau di `production`), `VALIDATION_ERROR` (`422` mode tak dikenal) |

---

## 2. Matriks Perilaku 4 Mode Fake Gateway

| Mode (`POST /test/payment-mode`) | Status `payment_attempts` | Event Awal di `payment_events` | Saldo Wallet & Kuota Promo | Status `orders` | Perilaku Retry |
| --- | --- | --- | --- | --- | --- |
| **`success`** *(default)* | `PAID` | `payment.paid` (`PROCESSED_PAID`) | Saldo terdebit `-total` + kuota promo `used += 1` atomik | `PAID` | Key sama -> response idempoten tanpa potong ulang; key baru -> `409 INVALID_STATE_TRANSITION` |
| **`fail`** | `FAILED` | `payment.failed` (`SIMULATED_FAIL`) | **Tidak berubah** | Tetap `PENDING_PAYMENT` | Key sama -> response `FAILED` idempoten; key baru -> aman dicoba ulang |
| **`timeout`** | `FAILED` (`reason=timeout`) | `payment.timeout` (`SIMULATED_TIMEOUT`) | **Tidak berubah** | Tetap `PENDING_PAYMENT` | Key sama -> response idempoten; key baru -> aman dicoba ulang saat mode pulih |
| **`delayed-callback`** | `PENDING` | `payment.pending` (`AWAITING_CALLBACK`) | **Belum berubah** (hanya pre-check saldo cukup) | Tetap `PENDING_PAYMENT` | Menunggu `POST /payments/callback`; bila dicoba ulang dengan key baru sebelum callback, attempt `PENDING` lama otomatis `CANCELLED` (`BR-16`) |

---

## 3. Diagram Sequence Alur Pembayaran & Idempotency (Mermaid)

### A. Alur Sinkron (`success`, `fail`, `timeout`) & Idempotency `BR-02`

```mermaid
sequenceDiagram
    participant QA as Client / QA Test
    participant API as FastAPI (/orders/{id}/pay)
    participant DB as PostgreSQL

    QA->>API: POST /orders/{id}/pay (Idempotency-Key: K-001, body: {"note": "run1"})
    API->>DB: SELECT Order FOR UPDATE
    API->>DB: Lookup payment_attempts (user_id, "K-001") -> belum ada

    alt Mode = success
        API->>DB: Lock Promo (used += 1) & Lock Wallet (debit -total + insert ledger)
        API->>DB: INSERT payment_attempts (PAID) & payment_events (payment.paid)
        API->>DB: UPDATE orders SET status = PAID, paid_at = now
        API-->>QA: 200 OK {attempt_status: "PAID", order.status: "PAID"}
    else Mode = fail atau timeout
        API->>DB: INSERT payment_attempts (FAILED) & payment_events (failed/timeout)
        Note over API,DB: Saldo, ledger, promo, dan status order TIDAK berubah
        API-->>QA: 200 OK {attempt_status: "FAILED", order.status: "PENDING_PAYMENT"}
    end

    Note over QA,API: Retry dengan Idempotency-Key SAMA & Payload SAMA
    QA->>API: POST /orders/{id}/pay (Idempotency-Key: K-001, body: {"note": "run1"})
    API->>DB: Lookup payment_attempts (user_id, "K-001") -> cocok!
    API-->>QA: 200 OK (hasil persis sama, TANPA debit kedua)

    Note over QA,API: Retry dengan Idempotency-Key SAMA tapi Payload BEDA (order lain / note beda)
    QA->>API: POST /orders/{id}/pay (Idempotency-Key: K-001, body: {"note": "tampered"})
    API-->>QA: 409 IDEMPOTENCY_CONFLICT
```

### B. Alur Asinkron (`delayed-callback`) & Webhook HMAC (`BR-11`, `BR-12`, `BR-13`)

```mermaid
sequenceDiagram
    participant QA as Client / QA Test
    participant GW as Fake Gateway Simulator
    participant API as FastAPI (/payments/callback)
    participant DB as PostgreSQL

    QA->>API: POST /test/payment-mode {"mode": "delayed-callback"}
    QA->>API: POST /orders/{id}/pay (Idempotency-Key: K-ASYNC-1)
    API->>DB: Pre-check saldo & promo -> INSERT payment_attempts (PENDING) + payment_events
    API-->>QA: 200 OK {attempt_id: A1, attempt_status: "PENDING", order.status: "PENDING_PAYMENT"}

    alt Signature HMAC Salah (BR-13)
        GW->>API: POST /payments/callback (X-Webhook-Signature: wrong, evt-bad)
        API->>DB: INSERT payment_events (signature_valid=false, REJECTED_INVALID_SIGNATURE) + COMMIT
        API-->>GW: 401 WEBHOOK_SIGNATURE_INVALID (status A1 & order tetap PENDING)
    else Callback Valid Pertama (status = PAID)
        GW->>API: POST /payments/callback (X-Webhook-Signature: valid HMAC, evt-001, A1, PAID)
        API->>DB: Lock Order -> Lock Attempt A1 -> SAVEPOINT (Promo used+=1 & Wallet debit)
        API->>DB: UPDATE A1 -> PAID, UPDATE Order -> PAID, INSERT payment_events (PROCESSED_PAID)
        API-->>GW: 200 OK {duplicate: false, attempt_status: "PAID", order_status: "PAID"}
    end

    Note over GW,API: Callback Ganda (provider_event_id sama: evt-001) — BR-11
    GW->>API: POST /payments/callback (valid HMAC, evt-001, A1, PAID)
    API->>DB: Deteksi (FAKE, evt-001) sudah ada
    API-->>GW: 200 OK {duplicate: true} (TIDAK memotong saldo lagi)

    Note over GW,API: Event Lama Datang Belakangan (evt-002, status: PENDING/FAILED) — BR-12
    GW->>API: POST /payments/callback (valid HMAC, evt-002, A1, PENDING)
    API->>DB: INSERT payment_events (IGNORED_TERMINAL_PAID)
    API-->>GW: 200 OK {attempt_status: "PAID", order_status: "PAID"} (status tidak mundur)
```

---

## 4. Cara Menghitung Signature HMAC Callback (`X-Webhook-Signature`)

Signature dihitung menggunakan **HMAC-SHA256** atas byte mentah body HTTP (`raw_body`) dengan kunci `WEBHOOK_SECRET` dari environment variable:

```python
import hashlib
import hmac

signature = hmac.new(
    WEBHOOK_SECRET.encode("utf-8"),
    raw_body_bytes,
    hashlib.sha256,
).hexdigest()
```
Header yang dikirim: `X-Webhook-Signature: <64-char-hex>` (atau `sha256=<64-char-hex>`).
