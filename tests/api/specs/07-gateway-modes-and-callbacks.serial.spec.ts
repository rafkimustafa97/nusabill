import crypto from 'node:crypto';
import { APIRequestContext, expect, test } from '@playwright/test';
import {
  bearerHeaders,
  expectErrorEnvelope,
  expectJsonSuccess,
  loginUser,
  signWebhookRawBody,
} from '../helpers/api-client';
import { TEST_ENV } from '../helpers/env';
import {
  advanceClock,
  assertInvariantsOk,
  runOrderExpiry,
  seedScenario,
  setClockOffset,
  setPaymentMode,
} from '../helpers/test-hooks';

interface OrderDto {
  id: string;
  user_id: string;
  status: string;
  subtotal: number;
  discount: number;
  total: number;
}

interface OrderPayResponseDto {
  order: OrderDto;
  attempt_id: string | null;
  attempt_status: string;
  amount: number;
  fee: number;
  wallet_balance: number;
}

interface PaymentCallbackResponseDto {
  event_id: string;
  provider_event_id: string;
  duplicate: boolean;
  processing_result: string;
  attempt_id: string | null;
  attempt_status: string | null;
  order_id: string | null;
  order_status: string | null;
}

interface AuditLogListDto {
  items: Array<{
    id: string;
    action: string;
    entity_type: string;
    entity_id: string;
    after_payload: Record<string, unknown> | null;
  }>;
  total: number;
}

interface ProductListDto {
  items: Array<{ id: string; sku: string; price: number }>;
}

async function setupCustomerAndPulsa50k(
  ctx: APIRequestContext,
  prefix: string,
  initialBalance = 200_000,
): Promise<{ email: string; accessToken: string; pulsa50kId: string }> {
  const email = `${prefix}.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
  await seedScenario(ctx, {
    users: [
      { key: prefix, email, role: 'CUSTOMER', status: 'ACTIVE', initial_balance: initialBalance },
    ],
  });
  const tokens = await loginUser(ctx, email);
  const products = await expectJsonSuccess<ProductListDto>(
    await ctx.get('/products?search=PULSA-REG-50K&page_size=20', {
      headers: bearerHeaders(tokens.access_token),
    }),
    200,
  );
  const pulsa50k = products.items.find((p) => p.sku === 'PULSA-REG-50K')!;
  return { email, accessToken: tokens.access_token, pulsa50kId: pulsa50k.id };
}

async function sendSignedCallback(
  ctx: APIRequestContext,
  payload: Record<string, unknown>,
  useSha256Prefix = false,
): Promise<PaymentCallbackResponseDto> {
  const rawBody = JSON.stringify(payload);
  const hex = signWebhookRawBody(rawBody);
  const sigHeader = useSha256Prefix ? `sha256=${hex}` : hex;
  const res = await ctx.fetch('/payments/callback', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Webhook-Signature': sigHeader,
    },
    data: rawBody,
  });
  return expectJsonSuccess<PaymentCallbackResponseDto>(res, 200);
}

test.describe('Module 7.2 (Serial Gateway & Clock) — 4 FakeGateway Modes, HMAC Forensic Webhooks, & Late/Race Settlement (Q15-D & Q16-D)', () => {
  test.afterEach(async ({ request }) => {
    await setClockOffset(request, 0);
    await setPaymentMode(request, 'success');
  });

  test('TC-PAY-007 & TC-PAY-012: FakeGateway fail & timeout modes record FAILED attempts without debiting wallet/promo; replaying failed key stays FAILED, while fresh key in success mode settles PAID', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay007', 100_000);
    const ord = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${ord.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: 'HEMAT10' },
      }),
      200,
    );

    // TC-PAY-012: fail mode & timeout mode
    await setPaymentMode(request, 'fail');
    const failKey = `pay-fail-1-${crypto.randomUUID()}`;
    const failAttempt = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': failKey }),
      }),
      200,
    );
    expect(failAttempt.attempt_status).toBe('FAILED');
    expect(failAttempt.order.status).toBe('PENDING_PAYMENT');
    expect(failAttempt.wallet_balance).toBe(100_000);

    await setPaymentMode(request, 'timeout');
    const timeoutAttempt = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `pay-timeout-1-${crypto.randomUUID()}`,
        }),
      }),
      200,
    );
    expect(timeoutAttempt.attempt_status).toBe('FAILED');
    expect(timeoutAttempt.order.status).toBe('PENDING_PAYMENT');
    expect(timeoutAttempt.wallet_balance).toBe(100_000);

    // TC-PAY-007: Switch back to success:
    // (a) Replaying failKey idempotently returns the historical FAILED attempt without debiting!
    await setPaymentMode(request, 'success');
    const replayFailed = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': failKey }),
      }),
      200,
    );
    expect(replayFailed.attempt_id).toBe(failAttempt.attempt_id);
    expect(replayFailed.attempt_status).toBe('FAILED');
    expect(replayFailed.wallet_balance).toBe(100_000);

    // (b) Retrying with a fresh Idempotency-Key settles the order to PAID!
    const retrySuccess = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `pay-ok-2-${crypto.randomUUID()}`,
        }),
      }),
      200,
    );
    expect(retrySuccess.attempt_status).toBe('PAID');
    expect(retrySuccess.order.status).toBe('PAID');
    expect(retrySuccess.wallet_balance).toBe(55_000); // 100k - (50k - 5k HEMAT10)
  });

  test('TC-PAY-008 & TC-PAY-019: Starting a new /pay auto-cancels stale PENDING attempt (BR-16), and any late PAID callback on FAILED/CANCELLED attempts is ignored forward-only (BR-12)', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay008', 150_000);
    const ord = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );

    // Create A1 = FAILED under 'fail' mode
    await setPaymentMode(request, 'fail');
    const aFailed = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `pay008-fail-${ord.id}`,
        }),
      }),
      200,
    );
    expect(aFailed.attempt_status).toBe('FAILED');

    // Create A2 = PENDING under 'delayed-callback' mode
    await setPaymentMode(request, 'delayed-callback');
    const aPending = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `pay008-pend-${ord.id}`,
        }),
      }),
      200,
    );
    expect(aPending.attempt_status).toBe('PENDING');

    // TC-PAY-008: Switch to 'success' and pay with fresh key -> auto-cancels A2 (CANCELLED) and settles A3 (PAID)
    await setPaymentMode(request, 'success');
    const aPaid = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `pay008-now-${ord.id}`,
        }),
      }),
      200,
    );
    expect(aPaid.order.status).toBe('PAID');
    expect(aPaid.wallet_balance).toBe(100_000);

    // TC-PAY-019: Late PAID callbacks arriving for A1 (FAILED) and A2 (CANCELLED) are ignored (BR-12) without double-debiting!
    const cbOnFailed = await sendSignedCallback(request, {
      provider_event_id: `evt-late-on-failed-${crypto.randomUUID()}`,
      attempt_id: aFailed.attempt_id,
      status: 'PAID',
    });
    expect(cbOnFailed.processing_result).toBe('IGNORED_TERMINAL_FAILED');
    expect(cbOnFailed.attempt_status).toBe('FAILED');

    const cbOnCancelled = await sendSignedCallback(request, {
      provider_event_id: `evt-late-on-cancelled-${crypto.randomUUID()}`,
      attempt_id: aPending.attempt_id,
      status: 'PAID',
    });
    expect(cbOnCancelled.processing_result).toBe('IGNORED_TERMINAL_CANCELLED');
    expect(cbOnCancelled.attempt_status).toBe('CANCELLED');

    const wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(100_000);
  });

  test('TC-PAY-013, TC-PAY-014, TC-PAY-017 & TC-PAY-018: delayed-callback settles PAID on valid HMAC (raw hex & sha256= prefix), deduplicates repeat provider_event_id (BR-11), and blocks backward transition from PAID (BR-12)', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay013', 200_000);
    await setPaymentMode(request, 'delayed-callback');

    const o1 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const o2 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );

    const pend1 = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${o1.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `pay013-o1-${o1.id}` }),
      }),
      200,
    );
    const pend2 = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${o2.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `pay014-o2-${o2.id}` }),
      }),
      200,
    );
    expect(pend1.wallet_balance).toBe(200_000); // Not debited while PENDING

    // TC-PAY-013: Valid raw hex HMAC settles O1 -> PAID, debits wallet, and issues Invoice
    const evt1Id = `evt-1-${crypto.randomUUID()}`;
    const settled1 = await sendSignedCallback(request, {
      provider_event_id: evt1Id,
      attempt_id: pend1.attempt_id,
      status: 'PAID',
    });
    expect(settled1.duplicate).toBe(false);
    expect(settled1.processing_result).toBe('PROCESSED_PAID');
    expect(settled1.attempt_status).toBe('PAID');
    expect(settled1.order_status).toBe('PAID');

    const inv1 = await request.get(`/orders/${o1.id}/invoice`, {
      headers: bearerHeaders(cust.accessToken),
    });
    expect(inv1.status()).toBe(200);

    // TC-PAY-014 (HTTP part): sha256=<hex> prefix settles O2 -> PAID (provider_ref-only lookup is also proven in pytest DB test)
    const settled2 = await sendSignedCallback(
      request,
      {
        provider_event_id: `evt-sha256-${crypto.randomUUID()}`,
        attempt_id: pend2.attempt_id,
        status: 'PAID',
      },
      true,
    );
    expect(settled2.processing_result).toBe('PROCESSED_PAID');
    expect(settled2.order_status).toBe('PAID');

    // TC-PAY-017 (BR-11): Replaying identical provider_event_id returns duplicate=true without 2nd debit
    const dup = await sendSignedCallback(request, {
      provider_event_id: evt1Id,
      attempt_id: pend1.attempt_id,
      status: 'PAID',
    });
    expect(dup.duplicate).toBe(true);
    expect(dup.event_id).toBe(settled1.event_id);

    // TC-PAY-018 (BR-12): Stale FAILED and PENDING events arriving after PAID are ignored (forward-only!)
    for (const staleStatus of ['FAILED', 'PENDING'] as const) {
      const stale = await sendSignedCallback(request, {
        provider_event_id: `evt-stale-${staleStatus}-${crypto.randomUUID()}`,
        attempt_id: pend1.attempt_id,
        status: staleStatus,
      });
      expect(stale.processing_result).toBe('IGNORED_TERMINAL_PAID');
      expect(stale.attempt_status).toBe('PAID');
      expect(stale.order_status).toBe('PAID');
    }

    const wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(100_000); // 200k - 50k (O1) - 50k (O2)
  });

  test('TC-PAY-015 & TC-PAY-016: Missing/invalid HMAC signature & 1-space raw-body tampering return 401 WEBHOOK_SIGNATURE_INVALID AND forensically persist REJECTED_INVALID_SIGNATURE in payment_events (BR-13)', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay015', 100_000);
    await setPaymentMode(request, 'delayed-callback');

    const ord = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const pend = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `pay015-${ord.id}` }),
      }),
      200,
    );

    // 1) Missing signature header -> 401 WEBHOOK_SIGNATURE_INVALID
    const badEvtMissing = `evt-nosig-${crypto.randomUUID()}`;
    await expectErrorEnvelope(
      await request.post('/payments/callback', {
        data: {
          provider_event_id: badEvtMissing,
          attempt_id: pend.attempt_id,
          status: 'PAID',
        },
      }),
      401,
      'WEBHOOK_SIGNATURE_INVALID',
    );

    // 2) Wrong signature ("deadbeef") -> 401 WEBHOOK_SIGNATURE_INVALID
    const badEvtWrong = `evt-badhex-${crypto.randomUUID()}`;
    await expectErrorEnvelope(
      await request.post('/payments/callback', {
        headers: { 'X-Webhook-Signature': 'deadbeef' },
        data: {
          provider_event_id: badEvtWrong,
          attempt_id: pend.attempt_id,
          status: 'PAID',
        },
      }),
      401,
      'WEBHOOK_SIGNATURE_INVALID',
    );

    // Forensic persistence proof (BR-13): Because `badEvtWrong` was committed to `payment_events`
    // with `processing_result = "REJECTED_INVALID_SIGNATURE"`, sending that exact `provider_event_id`
    // again WITH a valid signature hits BR-11 event deduplication and surfaces the stored forensic result!
    const forensicProof = await sendSignedCallback(request, {
      provider_event_id: badEvtWrong,
      attempt_id: pend.attempt_id,
      status: 'PAID',
    });
    expect(forensicProof.duplicate).toBe(true);
    expect(forensicProof.processing_result).toBe('REJECTED_INVALID_SIGNATURE');
    expect(forensicProof.attempt_status).toBe('PENDING');

    // 3) TC-PAY-016: Raw-body tamper sensitivity — compute valid HMAC over compact JSON, then add 1 trailing space!
    const compactJson = JSON.stringify({
      provider_event_id: `evt-tamper-${crypto.randomUUID()}`,
      attempt_id: pend.attempt_id,
      status: 'PAID',
    });
    const sigOverCompact = signWebhookRawBody(compactJson);
    const tamperedRawBody = `${compactJson} `; // +1 whitespace byte

    const tamperRes = await request.fetch('/payments/callback', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': sigOverCompact,
      },
      data: tamperedRawBody,
    });
    await expectErrorEnvelope(tamperRes, 401, 'WEBHOOK_SIGNATURE_INVALID');

    // Order remains PENDING_PAYMENT and wallet balance remains untouched at 100,000
    const reloadedOrder = await expectJsonSuccess<OrderDto>(
      await request.get(`/orders/${ord.id}`, { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(reloadedOrder.status).toBe('PENDING_PAYMENT');

    const wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(100_000);
  });

  test('TC-PAY-020: Valid callback with status=FAILED fails the attempt while keeping order PENDING_PAYMENT for retry', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay020', 100_000);
    await setPaymentMode(request, 'delayed-callback');

    const ord = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const pend = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `pay020-a1-${ord.id}` }),
      }),
      200,
    );

    const cbFail = await sendSignedCallback(request, {
      provider_event_id: `evt-cb-fail-${crypto.randomUUID()}`,
      attempt_id: pend.attempt_id,
      status: 'FAILED',
    });
    expect(cbFail.processing_result).toBe('ATTEMPT_FAILED');
    expect(cbFail.attempt_status).toBe('FAILED');
    expect(cbFail.order_status).toBe('PENDING_PAYMENT');

    // Customer can now pay cleanly with a new Idempotency-Key
    await setPaymentMode(request, 'success');
    const retryPaid = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `pay020-a2-${ord.id}` }),
      }),
      200,
    );
    expect(retryPaid.order.status).toBe('PAID');
  });

  test('TC-PAY-021 & TC-PAY-022: Late PAID callback after order EXPIRED writes AuditLog(LATE_CALLBACK_ON_EXPIRED_ORDER) and keeps order EXPIRED; late callback after CANCELLED keeps order CANCELLED (BR-15)', async ({
    request,
  }) => {
    await setClockOffset(request, 0);
    const cust = await setupCustomerAndPulsa50k(request, 'pay021', 150_000);
    await setPaymentMode(request, 'delayed-callback');

    const oExp = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const aExp = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oExp.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `pay021-exp-${oExp.id}` }),
      }),
      200,
    );

    const oCan = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const aCan = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oCan.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `pay022-can-${oCan.id}` }),
      }),
      200,
    );

    // TC-PAY-022: Cancel oCan, then deliver PAID callback
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oCan.id}/cancel`, {
        headers: bearerHeaders(cust.accessToken),
      }),
      200,
    );
    const cbAfterCancel = await sendSignedCallback(request, {
      provider_event_id: `evt-after-cancel-${crypto.randomUUID()}`,
      attempt_id: aCan.attempt_id,
      status: 'PAID',
    });
    expect(cbAfterCancel.processing_result).toBe('ORDER_NOT_PAYABLE_CANCELLED');
    expect(cbAfterCancel.order_status).toBe('CANCELLED');

    // TC-PAY-021: Advance clock +905s & expire oExp, then deliver PAID callback
    await advanceClock(request, 905);
    await runOrderExpiry(request);

    const cbAfterExpire = await sendSignedCallback(request, {
      provider_event_id: `evt-after-expire-${crypto.randomUUID()}`,
      attempt_id: aExp.attempt_id,
      status: 'PAID',
    });
    expect(cbAfterExpire.processing_result).toBe('ORDER_NOT_PAYABLE_EXPIRED');
    expect(cbAfterExpire.attempt_status).toBe('EXPIRED');
    expect(cbAfterExpire.order_status).toBe('EXPIRED');

    // Verify AuditLog(LATE_CALLBACK_ON_EXPIRED_ORDER) was written and no wallet debit occurred
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const audits = await expectJsonSuccess<AuditLogListDto>(
      await request.get(
        `/admin/audit-logs?action=LATE_CALLBACK_ON_EXPIRED_ORDER&entity_id=${oExp.id}`,
        { headers: bearerHeaders(admin.access_token) },
      ),
      200,
    );
    expect(audits.total).toBe(1);
    expect(audits.items[0]!.after_payload?.['attempt_id']).toBe(aExp.attempt_id);

    const freshCust = await loginUser(request, cust.email);
    const wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(freshCust.access_token) }),
      200,
    );
    expect(wallet.balance).toBe(150_000);
  });

  test('TC-PAY-023: Parallel Cancel-vs-Callback PAID Race maintains 100% atomic consistency (either PAID+debited+invoiced OR CANCELLED+untouched+un-invoiced)', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay023', 100_000);
    await setPaymentMode(request, 'delayed-callback');

    const ord = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const pend = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `pay023-${ord.id}` }),
      }),
      200,
    );

    const rawCb = JSON.stringify({
      provider_event_id: `evt-race-cancel-${crypto.randomUUID()}`,
      attempt_id: pend.attempt_id,
      status: 'PAID',
    });

    const [cancelRes, cbRes] = await Promise.all([
      request.post(`/orders/${ord.id}/cancel`, {
        headers: bearerHeaders(cust.accessToken),
      }),
      request.fetch('/payments/callback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Signature': signWebhookRawBody(rawCb),
        },
        data: rawCb,
      }),
    ]);

    expect(cancelRes.status()).toBeLessThan(500);
    expect(cbRes.status()).toBe(200);

    const finalOrd = await expectJsonSuccess<OrderDto>(
      await request.get(`/orders/${ord.id}`, { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    const wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    const invRes = await request.get(`/orders/${ord.id}/invoice`, {
      headers: bearerHeaders(cust.accessToken),
    });

    if (finalOrd.status === 'PAID') {
      expect(wallet.balance).toBe(50_000);
      expect(invRes.status()).toBe(200);
    } else {
      expect(finalOrd.status).toBe('CANCELLED');
      expect(wallet.balance).toBe(100_000);
      expect(invRes.status()).toBe(404);
    }

    await assertInvariantsOk(request);
  });

  test('TC-PAY-024: Insufficient Balance at Callback Time — when wallet funds are spent on another order before delayed PAID callback arrives, SAVEPOINT fails settlement cleanly without negative balance or orphan invoice', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay024', 50_000);

    const o1 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const o2 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );

    // 1) O1 starts delayed-callback while balance is Rp50,000 -> attempt PENDING
    await setPaymentMode(request, 'delayed-callback');
    const a1 = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${o1.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `pay024-o1-${o1.id}` }),
      }),
      200,
    );
    expect(a1.attempt_status).toBe('PENDING');

    // 2) Before O1 callback arrives, O2 pays synchronously and depletes wallet to Rp0
    await setPaymentMode(request, 'success');
    const paidO2 = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${o2.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `pay024-o2-${o2.id}` }),
      }),
      200,
    );
    expect(paidO2.wallet_balance).toBe(0);

    // 3) Delayed PAID callback now arrives for O1 -> SAVEPOINT catches INSUFFICIENT_BALANCE
    const cbRes = await sendSignedCallback(request, {
      provider_event_id: `evt-pay024-${crypto.randomUUID()}`,
      attempt_id: a1.attempt_id,
      status: 'PAID',
    });
    expect(cbRes.processing_result).toBe('SETTLEMENT_FAILED_INSUFFICIENT_BALANCE');
    expect(cbRes.attempt_status).toBe('FAILED');
    expect(cbRes.order_status).toBe('PENDING_PAYMENT');

    const wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(0);

    await expectErrorEnvelope(
      await request.get(`/orders/${o1.id}/invoice`, {
        headers: bearerHeaders(cust.accessToken),
      }),
      404,
      'NOT_FOUND',
    );

    await assertInvariantsOk(request);
  });

  test('TC-PAY-025: Callback payload validation — missing required status/blank provider_event_id returns 422 VALIDATION_ERROR; omitted refs or unknown attempt_id records UNKNOWN_ATTEMPT safely without 500', async ({
    request,
  }) => {
    // Invalid schema (blank provider_event_id) with valid HMAC -> 422 VALIDATION_ERROR
    const badRaw = JSON.stringify({ provider_event_id: '   ', status: 'PAID' });
    const badRes = await request.fetch('/payments/callback', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': signWebhookRawBody(badRaw),
      },
      data: badRaw,
    });
    await expectErrorEnvelope(badRes, 422, 'VALIDATION_ERROR');

    // No attempt_id/provider_ref AND unknown random attempt_id -> recorded safely as UNKNOWN_ATTEMPT (200 OK)
    const noRef = await sendSignedCallback(request, {
      provider_event_id: `evt-noref-${crypto.randomUUID()}`,
      status: 'PAID',
    });
    expect(noRef.processing_result).toBe('UNKNOWN_ATTEMPT');
    expect(noRef.attempt_id).toBeNull();

    const unknownUuid = await sendSignedCallback(request, {
      provider_event_id: `evt-unknown-${crypto.randomUUID()}`,
      attempt_id: crypto.randomUUID(),
      status: 'PAID',
    });
    expect(unknownUuid.processing_result).toBe('UNKNOWN_ATTEMPT');
    expect(unknownUuid.attempt_id).toBeNull();
  });
});
