import crypto from 'node:crypto';
import { APIRequestContext, expect, test } from '@playwright/test';
import {
  bearerHeaders,
  expectErrorEnvelope,
  expectJsonSuccess,
  loginUser,
} from '../helpers/api-client';
import { TEST_ENV } from '../helpers/env';
import { assertInvariantsOk, seedScenario } from '../helpers/test-hooks';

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

interface LedgerListDto {
  items: Array<{ id: string; type: string; amount: number; ref_id: string }>;
  total: number;
}

interface ProductListDto {
  items: Array<{ id: string; sku: string; price: number }>;
}

async function setupCustomerAndPulsa50k(
  ctx: APIRequestContext,
  prefix: string,
  initialBalance = 200_000,
): Promise<{ userId: string; email: string; accessToken: string; pulsa50kId: string }> {
  const email = `${prefix}.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
  const seeded = await seedScenario(ctx, {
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
  return {
    userId: seeded.users[0]!.id,
    email,
    accessToken: tokens.access_token,
    pulsa50kId: pulsa50k.id,
  };
}

async function createPendingOrder(
  ctx: APIRequestContext,
  accessToken: string,
  productId: string,
  qty = 1,
): Promise<OrderDto> {
  return expectJsonSuccess<OrderDto>(
    await ctx.post('/orders', {
      headers: bearerHeaders(accessToken),
      data: { items: [{ product_id: productId, qty }] },
    }),
    201,
  );
}

test.describe('Module 7.1 — Wallet Payment Mandatory Idempotency & Click Contention (Q15-D)', () => {
  test('TC-PAY-001: Missing or whitespace-only Idempotency-Key header on POST /orders/{id}/pay is rejected with 422 VALIDATION_ERROR', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay001', 100_000);
    const ord = await createPendingOrder(request, cust.accessToken, cust.pulsa50kId);

    // Missing header
    await expectErrorEnvelope(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken),
      }),
      422,
      'VALIDATION_ERROR',
    );

    // Blank whitespace header
    await expectErrorEnvelope(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': '    ' }),
      }),
      422,
      'VALIDATION_ERROR',
    );

    const unchanged = await expectJsonSuccess<OrderDto>(
      await request.get(`/orders/${ord.id}`, { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(unchanged.status).toBe('PENDING_PAYMENT');

    const wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(100_000);
  });

  test('TC-PAY-002: Idempotency-Key length BVA on /pay — 1 char (Min) and 128 chars (Max) succeed 200 PAID; 129 chars (Max+1) fails 422 VALIDATION_ERROR', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay002', 200_000);
    const o1 = await createPendingOrder(request, cust.accessToken, cust.pulsa50kId);
    const o2 = await createPendingOrder(request, cust.accessToken, cust.pulsa50kId);
    const o3 = await createPendingOrder(request, cust.accessToken, cust.pulsa50kId);

    const p1 = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${o1.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': 'x' }),
      }),
      200,
    );
    expect(p1.order.status).toBe('PAID');

    const p128 = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${o2.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': 'y'.repeat(128) }),
      }),
      200,
    );
    expect(p128.order.status).toBe('PAID');

    await expectErrorEnvelope(
      await request.post(`/orders/${o3.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': 'z'.repeat(129) }),
      }),
      422,
      'VALIDATION_ERROR',
    );
  });

  test('TC-PAY-003, TC-PAY-004, TC-PAY-005 & TC-PAY-006: Idempotent PAID replay never double-charges [Kills BUG_DOUBLE_CHARGE]; cross-order or note mismatch returns 409 IDEMPOTENCY_CONFLICT; fresh key on PAID order returns 409 INVALID_STATE_TRANSITION', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay003', 200_000);
    const o1 = await createPendingOrder(request, cust.accessToken, cust.pulsa50kId);
    const o2 = await createPendingOrder(request, cust.accessToken, cust.pulsa50kId);
    const key1 = `pay-k1-${crypto.randomUUID()}`;

    // TC-PAY-003: First pay + exact retry with same key & same note payload -> debits ONLY ONCE (200k -> 150k)
    const first = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${o1.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': key1 }),
        data: { note: 'beli pulsa' },
      }),
      200,
    );
    expect(first.order.status).toBe('PAID');
    expect(first.wallet_balance).toBe(150_000);

    const replay = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${o1.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': key1 }),
        data: { note: 'beli pulsa' },
      }),
      200,
    );
    expect(replay.attempt_id).toBe(first.attempt_id);
    expect(replay.wallet_balance).toBe(150_000);

    const ledger = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger?type=PURCHASE', {
        headers: bearerHeaders(cust.accessToken),
      }),
      200,
    );
    expect(ledger.total).toBe(1);
    expect(ledger.items[0]!.amount).toBe(-50_000);

    // TC-PAY-004: Reusing key1 on a different order (O2) -> 409 IDEMPOTENCY_CONFLICT
    await expectErrorEnvelope(
      await request.post(`/orders/${o2.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': key1 }),
        data: { note: 'beli pulsa' },
      }),
      409,
      'IDEMPOTENCY_CONFLICT',
    );
    expect(
      (
        await expectJsonSuccess<OrderDto>(
          await request.get(`/orders/${o2.id}`, { headers: bearerHeaders(cust.accessToken) }),
          200,
        )
      ).status,
    ).toBe('PENDING_PAYMENT');

    // TC-PAY-005: Reusing key1 on same order (O1) with different note payload -> 409 IDEMPOTENCY_CONFLICT
    await expectErrorEnvelope(
      await request.post(`/orders/${o1.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': key1 }),
        data: { note: 'diubah' },
      }),
      409,
      'IDEMPOTENCY_CONFLICT',
    );

    // TC-PAY-006: Sending a brand-new Idempotency-Key on already PAID O1 -> 409 INVALID_STATE_TRANSITION
    await expectErrorEnvelope(
      await request.post(`/orders/${o1.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `pay-k2-${crypto.randomUUID()}`,
        }),
      }),
      409,
      'INVALID_STATE_TRANSITION',
    );

    const finalWallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(finalWallet.balance).toBe(150_000);
  });

  test('TC-PAY-009: Payment executed on-behalf by CS or ADMIN debits the order owner customer wallet', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay009', 150_000);
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);

    const oCs = await createPendingOrder(request, cust.accessToken, cust.pulsa50kId);
    const oAdmin = await createPendingOrder(request, cust.accessToken, cust.pulsa50kId);

    const csPaid = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oCs.id}/pay`, {
        headers: bearerHeaders(cs.access_token, {
          'Idempotency-Key': `cs-pay-${oCs.id}`,
        }),
      }),
      200,
    );
    expect(csPaid.order.status).toBe('PAID');
    expect(csPaid.wallet_balance).toBe(100_000);

    const adminPaid = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oAdmin.id}/pay`, {
        headers: bearerHeaders(admin.access_token, {
          'Idempotency-Key': `admin-pay-${oAdmin.id}`,
        }),
      }),
      200,
    );
    expect(adminPaid.order.status).toBe('PAID');
    expect(adminPaid.wallet_balance).toBe(50_000);

    const custWallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(custWallet.balance).toBe(50_000);
  });

  test('TC-PAY-010: Parallel Same-Key Click Race — 4 simultaneous /pay requests with identical Idempotency-Key produce 0 HTTP 500s and exactly 1 wallet debit', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay010', 200_000);
    const ord = await createPendingOrder(request, cust.accessToken, cust.pulsa50kId);
    const sameKey = `same-click-race-${crypto.randomUUID()}`;

    const responses = await Promise.all(
      Array.from({ length: 4 }, () =>
        request.post(`/orders/${ord.id}/pay`, {
          headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': sameKey }),
        }),
      ),
    );

    for (const res of responses) {
      expect(res.status(), `Unexpected error in same-key /pay race: ${await res.text()}`).toBe(200);
    }

    const bodies = await Promise.all(responses.map((r) => r.json() as Promise<OrderPayResponseDto>));
    expect(new Set(bodies.map((b) => b.attempt_id)).size).toBe(1);

    const wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(150_000);

    const ledger = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger?type=PURCHASE', {
        headers: bearerHeaders(cust.accessToken),
      }),
      200,
    );
    expect(ledger.total).toBe(1);

    await assertInvariantsOk(request);
  });

  test('TC-PAY-011: Parallel Different-Key Click Race — 4 simultaneous /pay requests with DISTINCT keys on the same order serialize under Order FOR UPDATE: exact 1x 200 PAID + 3x 409 INVALID_STATE_TRANSITION', async ({
    request,
  }) => {
    const cust = await setupCustomerAndPulsa50k(request, 'pay011', 200_000);
    const ord = await createPendingOrder(request, cust.accessToken, cust.pulsa50kId);

    const responses = await Promise.all(
      Array.from({ length: 4 }, (_, idx) =>
        request.post(`/orders/${ord.id}/pay`, {
          headers: bearerHeaders(cust.accessToken, {
            'Idempotency-Key': `dk-${idx}-${crypto.randomUUID()}`,
          }),
        }),
      ),
    );

    const statuses = responses.map((r) => r.status());
    expect(statuses.filter((s) => s >= 500)).toHaveLength(0);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(3);

    for (const res of responses) {
      if (res.status() === 409) {
        await expectErrorEnvelope(res, 409, 'INVALID_STATE_TRANSITION');
      }
    }

    const wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(150_000);

    await assertInvariantsOk(request);
  });
});
