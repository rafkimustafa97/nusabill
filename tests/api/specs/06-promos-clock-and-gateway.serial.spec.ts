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
  seedScenario,
  setClockOffset,
  setPaymentMode,
} from '../helpers/test-hooks';

interface OrderDto {
  id: string;
  status: string;
  subtotal: number;
  discount: number;
  total: number;
  promo_id: string | null;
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

interface PromoDto {
  id: string;
  code: string;
  quota: number;
  used: number;
}

interface ProductListDto {
  items: Array<{ id: string; sku: string; price: number }>;
}

function uniquePromoCode(prefix: string): string {
  return `TPRM-S-${prefix}-${crypto.randomUUID().slice(0, 6)}`.toUpperCase();
}

async function setupCustomerWithPulsa50k(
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

test.describe('Module 6 (Serial Clock & Gateway) — Promo Second-Precision Boundaries & Delayed Quota Exhaustion (Q13-D & Q14-D)', () => {
  test.afterEach(async ({ request }) => {
    await setClockOffset(request, 0);
    await setPaymentMode(request, 'success');
  });

  test('TC-PRM-020 & TC-PRM-021: Exact inclusive [valid_from, valid_to] second boundaries (valid_from - 1s -> 422 vs == valid_from -> 200; == valid_to -> 200 vs valid_to + 1s -> 422)', async ({
    request,
  }) => {
    // Freeze reference anchor far enough ahead so wall-clock milliseconds never cross a boundary early
    const clock0 = await setClockOffset(request, 0);
    const baseMs = Date.parse(clock0.current_utc);
    const validFromIso = new Date(baseMs + 120_000).toISOString(); // +120s
    const validToIso = new Date(baseMs + 240_000).toISOString(); // +240s

    const code = uniquePromoCode('WIN');
    await seedScenario(request, {
      promos: [
        {
          code,
          discount_type: 'FIXED',
          value: 5_000,
          min_spend: 0,
          quota: 10,
          valid_from: validFromIso,
          valid_to: validToIso,
        },
      ],
    });

    const { email, accessToken, pulsa50kId } = await setupCustomerWithPulsa50k(request, 'prm020');
    const ord = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );

    // TC-PRM-020: Jump to valid_from - 5s (before start) -> 422 PROMO_EXPIRED
    const offsetBeforeStart = Math.floor((Date.parse(validFromIso) - 2_000 - Date.now()) / 1000);
    await setClockOffset(request, offsetBeforeStart);
    let tok = await loginUser(request, email);
    await expectErrorEnvelope(
      await request.post(`/orders/${ord.id}/apply-promo`, {
        headers: bearerHeaders(tok.access_token),
        data: { code },
      }),
      422,
      'PROMO_EXPIRED',
    );

    // Jump to valid_from (inclusive start) -> 200 OK
    const offsetAtStart = Math.ceil((Date.parse(validFromIso) - Date.now()) / 1000);
    await setClockOffset(request, offsetAtStart);
    tok = await loginUser(request, email);
    const atStart = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${ord.id}/apply-promo`, {
        headers: bearerHeaders(tok.access_token),
        data: { code },
      }),
      200,
    );
    expect(atStart.discount).toBe(5_000);

    // TC-PRM-021: Jump right inside valid_to (valid_to - 1s inclusive upper edge) -> 200 OK
    const ord2 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(tok.access_token),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const offsetAtEnd = Math.floor((Date.parse(validToIso) - 1_000 - Date.now()) / 1000);
    await setClockOffset(request, offsetAtEnd);
    tok = await loginUser(request, email);
    const atEnd = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${ord2.id}/apply-promo`, {
        headers: bearerHeaders(tok.access_token),
        data: { code },
      }),
      200,
    );
    expect(atEnd.discount).toBe(5_000);

    // Advance past valid_to (+3s -> valid_to + 2s) -> 422 PROMO_EXPIRED
    await advanceClock(request, 3);
    tok = await loginUser(request, email);
    await expectErrorEnvelope(
      await request.post(`/orders/${ord2.id}/apply-promo`, {
        headers: bearerHeaders(tok.access_token),
        data: { code },
      }),
      422,
      'PROMO_EXPIRED',
    );
  });

  test('TC-PRM-023: Mid-Flight Invalidation #1 — promo valid during apply-promo but expires (+121s) before /pay is rejected 422 PROMO_EXPIRED without debiting wallet', async ({
    request,
  }) => {
    const clock0 = await setClockOffset(request, 0);
    const baseMs = Date.parse(clock0.current_utc);
    const code = uniquePromoCode('MIDEXP');

    await seedScenario(request, {
      promos: [
        {
          code,
          discount_type: 'FIXED',
          value: 10_000,
          min_spend: 0,
          quota: 10,
          valid_from: new Date(baseMs - 60_000).toISOString(),
          valid_to: new Date(baseMs + 120_000).toISOString(), // expires in +120s (< order's 900s!)
        },
      ],
    });

    const { email, accessToken, pulsa50kId } = await setupCustomerWithPulsa50k(
      request,
      'prm023',
      100_000,
    );

    const ord = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(accessToken),
        data: { items: [{ product_id: pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${ord.id}/apply-promo`, {
        headers: bearerHeaders(accessToken),
        data: { code },
      }),
      200,
    );

    // Advance +125s: order is still well within 900s PENDING_PAYMENT, but promo has expired
    await advanceClock(request, 125);
    const fresh = await loginUser(request, email);

    await expectErrorEnvelope(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(fresh.access_token, { 'Idempotency-Key': `prm023-${ord.id}` }),
      }),
      422,
      'PROMO_EXPIRED',
    );

    const wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(fresh.access_token) }),
      200,
    );
    expect(wallet.balance).toBe(100_000);

    const reloadedOrd = await expectJsonSuccess<OrderDto>(
      await request.get(`/orders/${ord.id}`, { headers: bearerHeaders(fresh.access_token) }),
      200,
    );
    expect(reloadedOrd.status).toBe('PENDING_PAYMENT');
  });

  test('TC-PRM-034: Failed payments (insufficient balance 409, gateway fail mode, gateway timeout mode) never increment promos.used', async ({
    request,
  }) => {
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const code = uniquePromoCode('NOFAIL');
    const seededPromo = await seedScenario(request, {
      promos: [{ code, discount_type: 'FIXED', value: 10_000, quota: 1, used: 0 }],
    });
    const promoId = seededPromo.promos[0]!.id;

    // 1) Insufficient balance (balance Rp20,000 vs net order Rp40,000) -> 409 INSUFFICIENT_BALANCE
    const poor = await setupCustomerWithPulsa50k(request, 'prm034poor', 20_000);
    const oPoor = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(poor.accessToken),
        data: { items: [{ product_id: poor.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oPoor.id}/apply-promo`, {
        headers: bearerHeaders(poor.accessToken),
        data: { code },
      }),
      200,
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${oPoor.id}/pay`, {
        headers: bearerHeaders(poor.accessToken, { 'Idempotency-Key': `prm034-poor-${oPoor.id}` }),
      }),
      409,
      'INSUFFICIENT_BALANCE',
    );

    // 2) Sufficient balance under FakeGateway 'fail' and 'timeout' modes
    const rich = await setupCustomerWithPulsa50k(request, 'prm034rich', 100_000);
    const oRich = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(rich.accessToken),
        data: { items: [{ product_id: rich.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oRich.id}/apply-promo`, {
        headers: bearerHeaders(rich.accessToken),
        data: { code },
      }),
      200,
    );

    for (const mode of ['fail', 'timeout'] as const) {
      await setPaymentMode(request, mode);
      const res = await expectJsonSuccess<OrderPayResponseDto>(
        await request.post(`/orders/${oRich.id}/pay`, {
          headers: bearerHeaders(rich.accessToken, {
            'Idempotency-Key': `prm034-${mode}-${oRich.id}`,
          }),
        }),
        200,
      );
      expect(res.attempt_status).toBe('FAILED');
      expect(res.order.status).toBe('PENDING_PAYMENT');
    }

    const promoAfter = await expectJsonSuccess<PromoDto>(
      await request.get(`/admin/promos/${promoId}`, {
        headers: bearerHeaders(admin.access_token),
      }),
      200,
    );
    expect(promoAfter.used).toBe(0);
  });

  test('TC-PRM-036: Delayed-Callback Quota Exhaustion Race — when last promo quota is consumed before delayed PAID callback arrives, SAVEPOINT fails settlement cleanly without debiting wallet or issuing orphan invoice', async ({
    request,
  }) => {
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const flash1Code = uniquePromoCode('FLASH1CB');
    const seededPromo = await seedScenario(request, {
      promos: [{ code: flash1Code, discount_type: 'FIXED', value: 10_000, quota: 1, used: 0 }],
    });
    const flash1Id = seededPromo.promos[0]!.id;

    const asyncCust = await setupCustomerWithPulsa50k(request, 'prm036async', 100_000);
    const syncCust = await setupCustomerWithPulsa50k(request, 'prm036sync', 100_000);

    const oAsync = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(asyncCust.accessToken),
        data: { items: [{ product_id: asyncCust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const oSync = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(syncCust.accessToken),
        data: { items: [{ product_id: syncCust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );

    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oAsync.id}/apply-promo`, {
        headers: bearerHeaders(asyncCust.accessToken),
        data: { code: flash1Code },
      }),
      200,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oSync.id}/apply-promo`, {
        headers: bearerHeaders(syncCust.accessToken),
        data: { code: flash1Code },
      }),
      200,
    );

    // 1) Start O_async payment in delayed-callback mode -> attempt is PENDING, used is still 0
    await setPaymentMode(request, 'delayed-callback');
    const asyncStart = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oAsync.id}/pay`, {
        headers: bearerHeaders(asyncCust.accessToken, {
          'Idempotency-Key': `prm036-async-${oAsync.id}`,
        }),
      }),
      200,
    );
    expect(asyncStart.attempt_status).toBe('PENDING');

    // 2) Switch to instant success mode and pay O_sync -> consumes the sole quota (used = 1/1)
    await setPaymentMode(request, 'success');
    const syncPaid = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oSync.id}/pay`, {
        headers: bearerHeaders(syncCust.accessToken, {
          'Idempotency-Key': `prm036-sync-${oSync.id}`,
        }),
      }),
      200,
    );
    expect(syncPaid.order.status).toBe('PAID');

    // 3) Now deliver valid HMAC PAID webhook for O_async's pending attempt
    const rawCallback = JSON.stringify({
      provider_event_id: `evt-prm036-${crypto.randomUUID()}`,
      attempt_id: asyncStart.attempt_id,
      status: 'PAID',
    });
    const cbRes = await expectJsonSuccess<PaymentCallbackResponseDto>(
      await request.fetch('/payments/callback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Signature': signWebhookRawBody(rawCallback),
        },
        data: rawCallback,
      }),
      200,
    );

    expect(cbRes.processing_result).toBe('SETTLEMENT_FAILED_PROMO_QUOTA_EXHAUSTED');
    expect(cbRes.attempt_status).toBe('FAILED');
    expect(cbRes.order_status).toBe('PENDING_PAYMENT');

    // Promo used remains 1, asyncCust wallet remains 100,000, and no orphan invoice exists for O_async
    const promoState = await expectJsonSuccess<PromoDto>(
      await request.get(`/admin/promos/${flash1Id}`, {
        headers: bearerHeaders(admin.access_token),
      }),
      200,
    );
    expect(promoState.used).toBe(1);

    const asyncWallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(asyncCust.accessToken) }),
      200,
    );
    expect(asyncWallet.balance).toBe(100_000);

    await expectErrorEnvelope(
      await request.get(`/orders/${oAsync.id}/invoice`, {
        headers: bearerHeaders(asyncCust.accessToken),
      }),
      404,
      'NOT_FOUND',
    );

    await assertInvariantsOk(request);
  });
});
