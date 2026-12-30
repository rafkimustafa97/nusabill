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
  OrderStatusLiteral,
  runOrderExpiry,
  seedScenario,
  setClockOffset,
  setPaymentMode,
} from '../helpers/test-hooks';

interface OrderDto {
  id: string;
  user_id: string;
  status: OrderStatusLiteral;
  subtotal: number;
  discount: number;
  total: number;
  promo_id: string | null;
  expires_at: string | null;
  paid_at: string | null;
  created_at: string;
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
  order_status: OrderStatusLiteral | null;
}

interface PromoDto {
  id: string;
  code: string;
  quota: number;
  used: number;
}

interface ProductListDto {
  items: Array<{ id: string; sku: string; price: number }>;
}

async function createCustomerAndProduct(
  ctx: APIRequestContext,
  prefix: string,
  initialBalance = 200_000,
): Promise<{ email: string; accessToken: string; pulsa50kId: string }> {
  const email = `${prefix}.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
  await seedScenario(ctx, {
    users: [{ key: prefix, email, role: 'CUSTOMER', status: 'ACTIVE', initial_balance: initialBalance }],
  });
  const tokens = await loginUser(ctx, email);
  const prodList = await expectJsonSuccess<ProductListDto>(
    await ctx.get('/products?search=PULSA-REG-50K&page_size=20', {
      headers: bearerHeaders(tokens.access_token),
    }),
    200,
  );
  const pulsa50k = prodList.items.find((p) => p.sku === 'PULSA-REG-50K')!;
  return { email, accessToken: tokens.access_token, pulsa50kId: pulsa50k.id };
}

test.describe('Module 5.3 (Serial Clock & Gateway) — 15-Minute Expiry Window & Batch Sweep (Q11-D)', () => {
  test.afterEach(async ({ request }) => {
    await setClockOffset(request, 0);
    await setPaymentMode(request, 'success');
  });

  test('TC-ORD-042 & TC-ORD-043: At +899s (15m - 1s), PENDING_PAYMENT order remains valid for /pay, apply-promo, and /cancel', async ({
    request,
  }) => {
    await setClockOffset(request, 0);
    const { email, accessToken, pulsa50kId } = await createCustomerAndProduct(request, 'ord042');

    const [oPay, oPromoCancel] = await Promise.all([
      expectJsonSuccess<OrderDto>(
        await request.post('/orders', {
          headers: bearerHeaders(accessToken),
          data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
        }),
        201,
      ),
      expectJsonSuccess<OrderDto>(
        await request.post('/orders', {
          headers: bearerHeaders(accessToken),
          data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
        }),
        201,
      ),
    ]);

    // Advance +898s (accounting for <= 1s wall-clock elapsed so clock.now() < expires_at at 899s boundary)
    await advanceClock(request, 898);
    // Re-login at virtual clock +898s so JWT exp is fresh
    const freshTokens = await loginUser(request, email);

    // TC-ORD-042: Payment at 15m - 1s succeeds -> PAID
    const paid = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oPay.id}/pay`, {
        headers: bearerHeaders(freshTokens.access_token, {
          'Idempotency-Key': `ord042-${oPay.id}`,
        }),
      }),
      200,
    );
    expect(paid.order.status).toBe('PAID');

    // TC-ORD-043: apply-promo and /cancel at 15m - 1s both succeed -> CANCELLED
    const promoApplied = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oPromoCancel.id}/apply-promo`, {
        headers: bearerHeaders(freshTokens.access_token),
        data: { code: 'HEMAT10' },
      }),
      200,
    );
    expect(promoApplied.discount).toBe(5_000);

    const cancelled = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oPromoCancel.id}/cancel`, {
        headers: bearerHeaders(freshTokens.access_token),
      }),
      200,
    );
    expect(cancelled.status).toBe('CANCELLED');
  });

  test('TC-ORD-044, TC-ORD-045 & TC-ORD-046: At exact +900s (now >= expires_at), real-time guards on /pay, /cancel, apply-promo, and DELETE /promo return 409 and auto-transition order to EXPIRED', async ({
    request,
  }) => {
    await setClockOffset(request, 0);
    const { email, accessToken, pulsa50kId } = await createCustomerAndProduct(request, 'ord044');

    const oPay = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const oCancel = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const oApplyPromo = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const oDeletePromo = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oDeletePromo.id}/apply-promo`, {
        headers: bearerHeaders(accessToken),
        data: { code: 'HEMAT10' },
      }),
      200,
    );

    // Advance exact +900s WITHOUT calling /test/run-expiry
    await advanceClock(request, 900);
    const fresh = await loginUser(request, email);

    // TC-ORD-044: Real-time guard on /pay
    await expectErrorEnvelope(
      await request.post(`/orders/${oPay.id}/pay`, {
        headers: bearerHeaders(fresh.access_token, { 'Idempotency-Key': `ord044-${oPay.id}` }),
      }),
      409,
      'INVALID_STATE_TRANSITION',
    );
    expect(
      (
        await expectJsonSuccess<OrderDto>(
          await request.get(`/orders/${oPay.id}`, { headers: bearerHeaders(fresh.access_token) }),
          200,
        )
      ).status,
    ).toBe('EXPIRED');

    // TC-ORD-045: Real-time guard on /cancel -> order becomes EXPIRED (NOT CANCELLED!)
    await expectErrorEnvelope(
      await request.post(`/orders/${oCancel.id}/cancel`, {
        headers: bearerHeaders(fresh.access_token),
      }),
      409,
      'INVALID_STATE_TRANSITION',
    );
    expect(
      (
        await expectJsonSuccess<OrderDto>(
          await request.get(`/orders/${oCancel.id}`, { headers: bearerHeaders(fresh.access_token) }),
          200,
        )
      ).status,
    ).toBe('EXPIRED');

    // TC-ORD-046: Real-time guard on apply-promo & DELETE /promo
    await expectErrorEnvelope(
      await request.post(`/orders/${oApplyPromo.id}/apply-promo`, {
        headers: bearerHeaders(fresh.access_token),
        data: { code: 'HEMAT10' },
      }),
      409,
      'INVALID_STATE_TRANSITION',
    );
    expect(
      (
        await expectJsonSuccess<OrderDto>(
          await request.get(`/orders/${oApplyPromo.id}`, {
            headers: bearerHeaders(fresh.access_token),
          }),
          200,
        )
      ).status,
    ).toBe('EXPIRED');

    await expectErrorEnvelope(
      await request.delete(`/orders/${oDeletePromo.id}/promo`, {
        headers: bearerHeaders(fresh.access_token),
      }),
      409,
      'INVALID_STATE_TRANSITION',
    );
    expect(
      (
        await expectJsonSuccess<OrderDto>(
          await request.get(`/orders/${oDeletePromo.id}`, {
            headers: bearerHeaders(fresh.access_token),
          }),
          200,
        )
      ).status,
    ).toBe('EXPIRED');
  });

  test('TC-ORD-047: Submitting a 1-hour-old DRAFT starts a fresh 15-minute (900s) timer from submit time rather than created_at', async ({
    request,
  }) => {
    await setClockOffset(request, 0);
    const { email, accessToken, pulsa50kId } = await createCustomerAndProduct(request, 'ord047');

    const draft = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }], as_draft: true },
      }),
      201,
    );

    // Wait 1 hour (+3600s) and run expiry job -> DRAFT never expires
    await advanceClock(request, 3_600);
    await runOrderExpiry(request);
    const tokAt1h = await loginUser(request, email);

    const submitted = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${draft.id}/submit`, {
        headers: bearerHeaders(tokAt1h.access_token),
      }),
      200,
    );
    expect(submitted.status).toBe('PENDING_PAYMENT');

    // Advance another +898s (total +4498s since created_at, but < 900s since submit)
    await advanceClock(request, 898);
    const tokNearEnd = await loginUser(request, email);

    const paid = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${draft.id}/pay`, {
        headers: bearerHeaders(tokNearEnd.access_token, {
          'Idempotency-Key': `ord047-${draft.id}`,
        }),
      }),
      200,
    );
    expect(paid.order.status).toBe('PAID');
  });

  test('TC-ORD-048 & TC-ORD-049: Order cancellation and order expiry invalidate PENDING delayed-callback attempts (CANCELLED / EXPIRED) and preserve wallet balance & promo quota', async ({
    request,
  }) => {
    await setClockOffset(request, 0);
    const { email, accessToken, pulsa50kId } = await createCustomerAndProduct(
      request,
      'ord048',
      150_000,
    );
    const promoCode = `TORD49-${crypto.randomUUID().slice(0, 6)}`.toUpperCase();
    const seededPromo = await seedScenario(request, {
      promos: [
        {
          code: promoCode,
          discount_type: 'PERCENT',
          value: 1_000,
          min_spend: 10_000,
          quota: 5,
          used: 0,
        },
      ],
    });
    const promoId = seededPromo.promos[0]!.id;

    await setPaymentMode(request, 'delayed-callback');

    // TC-ORD-048: Create order -> start delayed-callback PENDING attempt -> cancel order
    const oCancel = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const pendingCancelPay = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oCancel.id}/pay`, {
        headers: bearerHeaders(accessToken, { 'Idempotency-Key': `ord048-${oCancel.id}` }),
      }),
      200,
    );
    expect(pendingCancelPay.attempt_status).toBe('PENDING');

    const cancelled = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oCancel.id}/cancel`, {
        headers: bearerHeaders(accessToken),
      }),
      200,
    );
    expect(cancelled.status).toBe('CANCELLED');

    // Verify attempt settles to CANCELLED without debiting wallet if late callback arrives
    const cbCancelRaw = JSON.stringify({
      provider_event_id: `evt-ord048-${crypto.randomUUID()}`,
      attempt_id: pendingCancelPay.attempt_id,
      status: 'PAID',
    });
    const cbCancel = await expectJsonSuccess<PaymentCallbackResponseDto>(
      await request.fetch('/payments/callback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Signature': signWebhookRawBody(cbCancelRaw),
        },
        data: cbCancelRaw,
      }),
      200,
    );
    expect(cbCancel.processing_result).toBe('ORDER_NOT_PAYABLE_CANCELLED');
    expect(cbCancel.attempt_status).toBe('CANCELLED');
    expect(cbCancel.order_status).toBe('CANCELLED');

    // TC-ORD-049: Create order with promo -> start PENDING attempt -> advance +900s -> run-expiry
    const oExpire = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oExpire.id}/apply-promo`, {
        headers: bearerHeaders(accessToken),
        data: { code: promoCode },
      }),
      200,
    );
    const pendingExpirePay = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oExpire.id}/pay`, {
        headers: bearerHeaders(accessToken, { 'Idempotency-Key': `ord049-${oExpire.id}` }),
      }),
      200,
    );
    expect(pendingExpirePay.attempt_status).toBe('PENDING');

    await advanceClock(request, 900);
    const sweep = await runOrderExpiry(request);
    expect(sweep.expired_order_ids).toContain(oExpire.id);

    const cbExpireRaw = JSON.stringify({
      provider_event_id: `evt-ord049-${crypto.randomUUID()}`,
      attempt_id: pendingExpirePay.attempt_id,
      status: 'PAID',
    });
    const cbExpire = await expectJsonSuccess<PaymentCallbackResponseDto>(
      await request.fetch('/payments/callback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Signature': signWebhookRawBody(cbExpireRaw),
        },
        data: cbExpireRaw,
      }),
      200,
    );
    expect(cbExpire.processing_result).toBe('ORDER_NOT_PAYABLE_EXPIRED');
    expect(cbExpire.attempt_status).toBe('EXPIRED');
    expect(cbExpire.order_status).toBe('EXPIRED');

    // Promo quota `used` remains 0 and customer wallet balance remains 150,000
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const promo = await expectJsonSuccess<PromoDto>(
      await request.get(`/admin/promos/${promoId}`, {
        headers: bearerHeaders(admin.access_token),
      }),
      200,
    );
    expect(promo.used).toBe(0);

    const freshCust = await loginUser(request, email);
    const wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(freshCust.access_token) }),
      200,
    );
    expect(wallet.balance).toBe(150_000);
  });

  test('TC-ORD-021, TC-ORD-050, TC-ORD-051 & TC-ORD-052: Batch Multi-Order Expiry Sweep expires ONLY overdue PENDING_PAYMENT orders, is idempotent on immediate re-run, and preserves invariants', async ({
    request,
  }) => {
    await setClockOffset(request, 0);
    // Clean out any leftover overdue orders from prior tests before setting up our controlled batch
    await runOrderExpiry(request);

    const { email, accessToken, pulsa50kId } = await createCustomerAndProduct(
      request,
      'ord050',
      200_000,
    );

    // At t = 0: create O_draft, O_paid, O_cancel, and O_900s (which will be 905s old at sweep time)
    const oDraft = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }], as_draft: true },
      }),
      201,
    );
    const oPaid = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oPaid.id}/pay`, {
        headers: bearerHeaders(accessToken, { 'Idempotency-Key': `ord050-paid-${oPaid.id}` }),
      }),
      200,
    );
    const oCancel = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oCancel.id}/cancel`, {
        headers: bearerHeaders(accessToken),
      }),
      200,
    );
    const oOverdue = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );

    // Advance +10s and create O_young (which will be only ~895s old when we sweep at t = 905s)
    await advanceClock(request, 10);
    const oYoung = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );

    // Advance +895s -> total +905s since t=0 (oOverdue is >= 900s old; oYoung is ~895s old < 900s)
    await advanceClock(request, 895);

    // TC-ORD-021 & TC-ORD-050: Run batch expiry sweep
    const sweep1 = await runOrderExpiry(request);
    expect(sweep1.expired_order_ids).toContain(oOverdue.id);
    expect(sweep1.expired_order_ids).not.toContain(oYoung.id);
    expect(sweep1.expired_order_ids).not.toContain(oDraft.id);
    expect(sweep1.expired_order_ids).not.toContain(oPaid.id);
    expect(sweep1.expired_order_ids).not.toContain(oCancel.id);

    const fresh = await loginUser(request, email);
    for (const [ordId, expectedStatus] of [
      [oOverdue.id, 'EXPIRED'],
      [oYoung.id, 'PENDING_PAYMENT'],
      [oDraft.id, 'DRAFT'],
      [oPaid.id, 'PAID'],
      [oCancel.id, 'CANCELLED'],
    ] as const) {
      const dto = await expectJsonSuccess<OrderDto>(
        await request.get(`/orders/${ordId}`, { headers: bearerHeaders(fresh.access_token) }),
        200,
      );
      expect(dto.status).toBe(expectedStatus);
    }

    // TC-ORD-051: Immediate re-run without advancing clock is idempotent (0 expired)
    const sweep2 = await runOrderExpiry(request);
    expect(sweep2.expired_count).toBe(0);
    expect(sweep2.expired_order_ids).toEqual([]);

    // TC-ORD-052: Financial invariants remain intact
    await assertInvariantsOk(request);
  });
});
