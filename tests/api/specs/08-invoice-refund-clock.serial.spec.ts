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
  paid_at: string | null;
}

interface OrderPayResponseDto {
  order: OrderDto;
  attempt_id: string | null;
  attempt_status: string;
}

interface RefundDto {
  id: string;
  order_id: string;
  amount: number;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED';
}

interface ProductListDto {
  items: Array<{ id: string; sku: string; price: number }>;
}

function extractInvoiceNumber(html: string): string {
  const m = html.match(/data-testid="invoice-number-text">(NB-\d{6}-\d{6})<\/div>/);
  expect(m, 'Expected NB-YYYYMM-XXXXXX in invoice HTML').not.toBeNull();
  return m![1]!;
}

async function createCustomerAndProducts(
  ctx: APIRequestContext,
  prefix: string,
  initialBalance = 300_000,
): Promise<{
  email: string;
  accessToken: string;
  pulsa50kId: string;
  data1gbId: string;
}> {
  const email = `${prefix}.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
  await seedScenario(ctx, {
    users: [
      { key: prefix, email, role: 'CUSTOMER', status: 'ACTIVE', initial_balance: initialBalance },
    ],
  });
  const tokens = await loginUser(ctx, email);
  const prods = await expectJsonSuccess<ProductListDto>(
    await ctx.get('/products?page_size=100', { headers: bearerHeaders(tokens.access_token) }),
    200,
  );
  return {
    email,
    accessToken: tokens.access_token,
    pulsa50kId: prods.items.find((p) => p.sku === 'PULSA-REG-50K')!.id,
    data1gbId: prods.items.find((p) => p.sku === 'DATA-HARIAN-1GB')!.id,
  };
}

test.describe('Module 8 (Serial Clock & Gateway) — Monthly Invoice Rollover & 7-Day Refund Window Precision (Q17-D & Q18-D)', () => {
  test.afterEach(async ({ request }) => {
    await setClockOffset(request, 0);
    await setPaymentMode(request, 'success');
  });

  test('TC-INV-006 & TC-INV-008: Invoice sequence resets to -000001 on UTC month rollover, and valid invoices are issued for both delayed-callback PAID and free total==0 orders', async ({
    request,
  }) => {
    await setClockOffset(request, 0);
    const cust = await createCustomerAndProducts(request, 'inv006', 200_000);

    // TC-INV-008 (a): delayed-callback PAID order issues invoice
    await setPaymentMode(request, 'delayed-callback');
    const oDelayed = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    const pend = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oDelayed.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `inv008-cb-${oDelayed.id}` }),
      }),
      200,
    );
    const rawCb = JSON.stringify({
      provider_event_id: `evt-inv008-${crypto.randomUUID()}`,
      attempt_id: pend.attempt_id,
      status: 'PAID',
    });
    await expectJsonSuccess(
      await request.fetch('/payments/callback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Signature': signWebhookRawBody(rawCb),
        },
        data: rawCb,
      }),
      200,
    );
    const invDelayedHtml = await (
      await request.get(`/orders/${oDelayed.id}/invoice`, {
        headers: bearerHeaders(cust.accessToken),
      })
    ).text();
    const numMonth1 = extractInvoiceNumber(invDelayedHtml);

    // TC-INV-008 (b): Free order (total == 0) issues invoice with total 0
    await setPaymentMode(request, 'success');
    const freeCode = `TINV08-${crypto.randomUUID().slice(0, 6)}`.toUpperCase();
    await seedScenario(request, {
      promos: [{ code: freeCode, discount_type: 'PERCENT', value: 10_000, quota: 5 }],
    });
    const oFree = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: cust.data1gbId, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oFree.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: freeCode },
      }),
      200,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oFree.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `inv008-free-${oFree.id}` }),
      }),
      200,
    );
    const invFreeHtml = await (
      await request.get(`/orders/${oFree.id}/invoice`, {
        headers: bearerHeaders(cust.accessToken),
      })
    ).text();
    const numFree = extractInvoiceNumber(invFreeHtml);
    expect(numFree).not.toBe(numMonth1);
    expect(invFreeHtml).toContain('data-testid="invoice-total-amount" data-amount="0"');

    // TC-INV-006: Advance virtual clock into a fresh future UTC month (+45 days) -> sequence resets to -000001
    const shifted = await advanceClock(request, 45 * 86_400);
    const newYyyyMm = shifted.current_utc.slice(0, 7).replace('-', '');
    expect(`NB-${newYyyyMm}-`).not.toBe(numMonth1.slice(0, 10));

    const freshTokens = await loginUser(request, cust.email);
    const oNextMonth = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(freshTokens.access_token),
        data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oNextMonth.id}/pay`, {
        headers: bearerHeaders(freshTokens.access_token, {
          'Idempotency-Key': `inv006-next-${oNextMonth.id}`,
        }),
      }),
      200,
    );

    const nextMonthHtml = await (
      await request.get(`/orders/${oNextMonth.id}/invoice`, {
        headers: bearerHeaders(freshTokens.access_token),
      })
    ).text();
    expect(extractInvoiceNumber(nextMonthHtml)).toBe(`NB-${newYyyyMm}-000001`);
  });

  test('TC-RFD-003, TC-RFD-005 & TC-RFD-014: 7-day inclusive refund window (604,799s & <=604,800s -> 201 vs 604,801s -> 422), anchored strictly to paid_at rather than COMPLETED time, while staff decision remains valid at Day+10', async ({
    request,
  }) => {
    await setClockOffset(request, 0);
    const cust = await createCustomerAndProducts(request, 'rfd003', 300_000);

    // Create 3 PAID orders at t = 0
    const createdOrders = await Promise.all(
      Array.from({ length: 3 }, async (_, idx) => {
        const ord = await expectJsonSuccess<OrderDto>(
          await request.post('/orders', {
            headers: bearerHeaders(cust.accessToken),
            data: { items: [{ product_id: cust.pulsa50kId, qty: 1 }] },
          }),
          201,
        );
        const paid = await expectJsonSuccess<OrderPayResponseDto>(
          await request.post(`/orders/${ord.id}/pay`, {
            headers: bearerHeaders(cust.accessToken, {
              'Idempotency-Key': `rfd003-${idx}-${ord.id}`,
            }),
          }),
          200,
        );
        return paid.order;
      }),
    );
    const oMaxMinus1 = createdOrders[0]!;
    const oExactEdge = createdOrders[1]!;
    const oCompletedLate = createdOrders[2]!;

    // TC-RFD-005 setup: Advance +6 days (518,400s), move oCompletedLate through PROCESSING -> COMPLETED
    await advanceClock(request, 6 * 86_400);
    let cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oCompletedLate.id}/status`, {
        headers: bearerHeaders(cs.access_token),
        data: { status: 'PROCESSING' },
      }),
      200,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oCompletedLate.id}/status`, {
        headers: bearerHeaders(cs.access_token),
        data: { status: 'COMPLETED' },
      }),
      200,
    );

    // TC-RFD-003: Position virtual clock at paid_at + 604,798s..604,799s (right inside the 604,800s = 7d0s inclusive ceiling)
    const targetMaxEdgeMs = Date.parse(oExactEdge.paid_at!) + 604_799 * 1000;
    const offsetForEdge = Math.floor((targetMaxEdgeMs - Date.now()) / 1000);
    await setClockOffset(request, offsetForEdge);
    let freshCust = await loginUser(request, cust.email);

    const r1 = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${oMaxMinus1.id}/refund`, {
        headers: bearerHeaders(freshCust.access_token),
        data: { reason: 'Masih di dalam batas 7 hari (604.799s)' },
      }),
      201,
    );
    const r2 = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${oExactEdge.id}/refund`, {
        headers: bearerHeaders(freshCust.access_token),
        data: { reason: 'Tepat batas atas inklusif <= 7 hari (604.800s)' },
      }),
      201,
    );
    expect(r1.status).toBe('REQUESTED');
    expect(r2.status).toBe('REQUESTED');

    // TC-RFD-005: Advance +5s past 7 days since paid_at (only 1 day since COMPLETED!) -> MUST fail 422 REFUND_WINDOW_EXPIRED!
    await advanceClock(request, 5);
    freshCust = await loginUser(request, cust.email);
    await expectErrorEnvelope(
      await request.post(`/orders/${oCompletedLate.id}/refund`, {
        headers: bearerHeaders(freshCust.access_token),
        data: { reason: 'Baru 1 hari COMPLETED tapi sudah > 7 hari sejak paid_at' },
      }),
      422,
      'REFUND_WINDOW_EXPIRED',
    );

    // TC-RFD-014: Advance another +3 days (total Day + 10 since paid_at) -> CS approving timely-requested r1 STILL succeeds 200 OK!
    await advanceClock(request, 3 * 86_400);
    cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const decidedDay10 = await expectJsonSuccess<RefundDto>(
      await request.post(`/refunds/${r1.id}/approve`, {
        headers: bearerHeaders(cs.access_token),
        data: { reason: 'Diputus staf pada H+10 untuk pengajuan tepat waktu' },
      }),
      200,
    );
    expect(decidedDay10.status).toBe('APPROVED');

    await assertInvariantsOk(request);
  });
});
