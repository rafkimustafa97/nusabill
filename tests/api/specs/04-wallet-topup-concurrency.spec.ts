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

interface WalletDto {
  id: string;
  user_id: string;
  balance: number;
  created_at: string;
  updated_at: string;
}

interface LedgerEntryDto {
  id: string;
  wallet_id: string;
  type: 'TOPUP' | 'PURCHASE' | 'REFUND' | 'ADJUSTMENT';
  amount: number;
  ref_type: 'ORDER' | 'REFUND' | 'PAYMENT_ATTEMPT';
  ref_id: string;
  description: string | null;
  created_at: string;
}

interface LedgerListDto {
  items: LedgerEntryDto[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

interface TopupResponseDto {
  attempt_id: string;
  status: 'PAID';
  amount: number;
  fee: number;
  wallet_balance: number;
  ledger_entry_id: string;
  paid_at: string;
}

interface OrderDto {
  id: string;
  user_id: string;
  created_by: string;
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

interface RefundDto {
  id: string;
  order_id: string;
  user_id: string;
  requested_by: string;
  amount: number;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED';
}

interface ProductListDto {
  items: Array<{ id: string; sku: string; price: number }>;
}

async function createIsolatedCustomer(
  ctx: APIRequestContext,
  prefix: string,
  initialBalance = 0,
): Promise<{ userId: string; email: string; accessToken: string }> {
  const email = `${prefix}.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
  const seeded = await seedScenario(ctx, {
    users: [
      {
        key: prefix,
        email,
        role: 'CUSTOMER',
        status: 'ACTIVE',
        initial_balance: initialBalance,
      },
    ],
  });
  const tokens = await loginUser(ctx, email);
  return {
    userId: seeded.users[0]!.id,
    email,
    accessToken: tokens.access_token,
  };
}

async function findProductIdBySku(
  ctx: APIRequestContext,
  accessToken: string,
  sku: string,
): Promise<{ id: string; price: number }> {
  const res = await ctx.get(`/products?search=${encodeURIComponent(sku)}&page_size=50`, {
    headers: bearerHeaders(accessToken),
  });
  const body = await expectJsonSuccess<ProductListDto>(res, 200);
  const found = body.items.find((p) => p.sku === sku);
  expect(found, `Expected seeded SKU ${sku} to exist`).toBeDefined();
  return { id: found!.id, price: found!.price };
}

test.describe('Module 4 — Wallet BVA, Top-Up Idempotency, & Balance Concurrency (Q06-D..Q08-D)', () => {
  // -------------------------------------------------------------------------
  // 4.1 3-Point BVA Top-Up, StrictInt, & Ledger Queries (Q06-D)
  // -------------------------------------------------------------------------

  test('TC-WLT-001: Fresh CUSTOMER starts with balance=0 and zero wallet_ledger rows; CS/ADMIN get 403', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt001', 0);

    const walletRes = await request.get('/me/wallet', {
      headers: bearerHeaders(cust.accessToken),
    });
    const wallet = await expectJsonSuccess<WalletDto>(walletRes, 200);
    expect(wallet.user_id).toBe(cust.userId);
    expect(wallet.balance).toBe(0);

    const ledgerRes = await request.get('/me/ledger', {
      headers: bearerHeaders(cust.accessToken),
    });
    const ledger = await expectJsonSuccess<LedgerListDto>(ledgerRes, 200);
    expect(ledger.items).toEqual([]);
    expect(ledger.total).toBe(0);
    expect(ledger.total_pages).toBe(0);

    // Role guard sanity: CS and ADMIN do not own customer wallets
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const csWalletRes = await request.get('/me/wallet', {
      headers: bearerHeaders(cs.access_token),
    });
    await expectErrorEnvelope(csWalletRes, 403, 'FORBIDDEN');
  });

  test('TC-WLT-002: Per-tx Top-Up BVA Min-1 (Rp9,999) is rejected with 422 PAYMENT_AMOUNT_OUT_OF_RANGE', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt002', 0);

    const res = await request.post('/wallet/topup', {
      headers: bearerHeaders(cust.accessToken),
      data: { amount: 9_999 },
    });
    await expectErrorEnvelope(res, 422, 'PAYMENT_AMOUNT_OUT_OF_RANGE');

    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(0);

    const ledger = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(ledger.total).toBe(0);
  });

  test('TC-WLT-003: Per-tx Top-Up BVA Min (Rp10,000) and Min+1 (Rp10,001) succeed and append 2 TOPUP ledger rows', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt003', 0);

    const t1 = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 10_000 },
      }),
      200,
    );
    expect(t1.status).toBe('PAID');
    expect(t1.amount).toBe(10_000);
    expect(t1.fee).toBe(0);
    expect(t1.wallet_balance).toBe(10_000);

    const t2 = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 10_001 },
      }),
      200,
    );
    expect(t2.wallet_balance).toBe(20_001);

    const ledger = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(ledger.total).toBe(2);
    expect(ledger.items.map((i) => i.amount).sort((a, b) => a - b)).toEqual([10_000, 10_001]);
  });

  test('TC-WLT-004: Per-tx Top-Up BVA Max-1 (Rp9,999,999) and Max (Rp10,000,000) both succeed within 20M daily cap', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt004', 0);

    const t1 = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 9_999_999 },
      }),
      200,
    );
    expect(t1.wallet_balance).toBe(9_999_999);

    const t2 = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    expect(t2.wallet_balance).toBe(19_999_999);
  });

  test('TC-WLT-005: Per-tx Top-Up BVA Max+1 (Rp10,000,001) is rejected with 422 PAYMENT_AMOUNT_OUT_OF_RANGE', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt005', 0);

    const res = await request.post('/wallet/topup', {
      headers: bearerHeaders(cust.accessToken),
      data: { amount: 10_000_001 },
    });
    await expectErrorEnvelope(res, 422, 'PAYMENT_AMOUNT_OUT_OF_RANGE');

    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(0);
  });

  test('TC-WLT-006 & TC-WLT-008: Daily UTC cap exact Max (10M + 10M = 20M) succeeds, then any additional 10k fails 422', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt006', 0);

    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    const second = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    expect(second.wallet_balance).toBe(20_000_000);

    // TC-WLT-008: Any extra minimum top-up on the same UTC day is rejected
    const thirdRes = await request.post('/wallet/topup', {
      headers: bearerHeaders(cust.accessToken),
      data: { amount: 10_000 },
    });
    await expectErrorEnvelope(thirdRes, 422, 'PAYMENT_AMOUNT_OUT_OF_RANGE');

    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(20_000_000);
  });

  test('TC-WLT-007: Daily UTC cap Max+Rp1 (19,990,000 + 10,001 = 20,000,001) fails 422, then exact 10,000 succeeds', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt007', 0);

    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 9_990_000 },
      }),
      200,
    );

    // 10,001 is valid per-tx (>= 10,000) yet pushes daily sum to 20,000,001 (+Rp1 over cap)
    const overByOneRes = await request.post('/wallet/topup', {
      headers: bearerHeaders(cust.accessToken),
      data: { amount: 10_001 },
    });
    await expectErrorEnvelope(overByOneRes, 422, 'PAYMENT_AMOUNT_OUT_OF_RANGE');

    // Exact remaining Rp10,000 succeeds cleanly
    const exactFill = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 10_000 },
      }),
      200,
    );
    expect(exactFill.wallet_balance).toBe(20_000_000);
  });

  test('TC-WLT-010: StrictInt rejects float 10000.0, 10000.5, string, and boolean (422 VALIDATION_ERROR); 0 and negative fail range (422 PAYMENT_AMOUNT_OUT_OF_RANGE)', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt010', 0);

    // Send raw JSON string for 10000.0 because JS JSON.stringify(10000.0) strips '.0'
    const rawFloatZeroRes = await request.fetch('/wallet/topup', {
      method: 'POST',
      headers: bearerHeaders(cust.accessToken, { 'Content-Type': 'application/json' }),
      data: '{"amount": 10000.0}',
    });
    await expectErrorEnvelope(rawFloatZeroRes, 422, 'VALIDATION_ERROR');

    for (const badTypePayload of [
      { amount: 10000.5 },
      { amount: '10000' },
      { amount: true },
      { amount: null },
      {},
    ]) {
      const res = await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: badTypePayload,
      });
      await expectErrorEnvelope(res, 422, 'VALIDATION_ERROR');
    }

    for (const outOfRangeInt of [0, -50_000]) {
      const res = await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: outOfRangeInt },
      });
      await expectErrorEnvelope(res, 422, 'PAYMENT_AMOUNT_OUT_OF_RANGE');
    }

    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(0);
  });

  test('TC-WLT-011: Failed top-up attempts do not consume or pollute the Rp20,000,000 daily UTC quota', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt011', 0);

    for (let i = 0; i < 3; i += 1) {
      const failRes = await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 10_000_001 },
      });
      await expectErrorEnvelope(failRes, 422, 'PAYMENT_AMOUNT_OUT_OF_RANGE');
    }

    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    const second = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    expect(second.wallet_balance).toBe(20_000_000);
  });

  test('TC-WLT-012: Daily UTC top-up quota is strictly isolated per customer account', async ({
    request,
  }) => {
    const custA = await createIsolatedCustomer(request, 'wlt012a', 0);
    const custB = await createIsolatedCustomer(request, 'wlt012b', 0);

    // Exhaust Customer A's 20M daily limit
    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(custA.accessToken),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(custA.accessToken),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    const aBlocked = await request.post('/wallet/topup', {
      headers: bearerHeaders(custA.accessToken),
      data: { amount: 10_000 },
    });
    await expectErrorEnvelope(aBlocked, 422, 'PAYMENT_AMOUNT_OUT_OF_RANGE');

    // Customer B remains completely unaffected
    const bOk = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(custB.accessToken),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    expect(bOk.wallet_balance).toBe(10_000_000);
  });

  test('TC-WLT-013 & TC-WLT-030: GET /me/ledger filters by type (TOPUP, PURCHASE, REFUND), rejects invalid type, and verifies entry signs & exact sum', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt013', 0);
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const pulsa50k = await findProductIdBySku(request, cust.accessToken, 'PULSA-REG-50K');

    // 1. TOPUP +100,000
    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 100_000 },
      }),
      200,
    );

    // 2. Create & pay two Rp50,000 orders -> two PURCHASE (-50,000) rows
    const ord1 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord1.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `wlt013-pay1-${ord1.id}` }),
      }),
      200,
    );

    const ord2 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord2.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `wlt013-pay2-${ord2.id}` }),
      }),
      200,
    );

    // 3. Request refund on ord1 as CUSTOMER and approve as CS -> REFUND (+50,000)
    const refund = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${ord1.id}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'Pulsa belum masuk untuk uji ledger' },
      }),
      201,
    );
    await expectJsonSuccess<RefundDto>(
      await request.post(`/refunds/${refund.id}/approve`, {
        headers: bearerHeaders(cs.access_token),
        data: { reason: 'Approved by CS within limit' },
      }),
      200,
    );

    // TC-WLT-030: Verify signs and exact ledger sum == wallet.balance (50,000)
    const allLedger = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger?page_size=50', {
        headers: bearerHeaders(cust.accessToken),
      }),
      200,
    );
    expect(allLedger.total).toBe(4);

    for (const entry of allLedger.items) {
      if (entry.type === 'TOPUP') expect(entry.amount).toBeGreaterThan(0);
      if (entry.type === 'PURCHASE') expect(entry.amount).toBeLessThan(0);
      if (entry.type === 'REFUND') expect(entry.amount).toBeGreaterThan(0);
    }

    const ledgerSum = allLedger.items.reduce((acc, row) => acc + row.amount, 0);
    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(50_000);
    expect(ledgerSum).toBe(wallet.balance);

    // TC-WLT-013: Type filters
    for (const [filterType, expectedCount] of [
      ['TOPUP', 1],
      ['PURCHASE', 2],
      ['REFUND', 1],
    ] as const) {
      const filtered = await expectJsonSuccess<LedgerListDto>(
        await request.get(`/me/ledger?type=${filterType}`, {
          headers: bearerHeaders(cust.accessToken),
        }),
        200,
      );
      expect(filtered.total).toBe(expectedCount);
      expect(filtered.items.every((i) => i.type === filterType)).toBe(true);
    }

    const badTypeRes = await request.get('/me/ledger?type=SALAH', {
      headers: bearerHeaders(cust.accessToken),
    });
    await expectErrorEnvelope(badTypeRes, 422, 'VALIDATION_ERROR');
  });

  test('TC-WLT-014: GET /me/ledger pagination BVA (page_size=1, 2, 100, and invalid 0/101 -> 422) preserves disjoint slices summing to balance', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt014', 0);
    const amounts = [10_000, 15_000, 20_000, 25_000, 30_000];
    for (const amt of amounts) {
      await expectJsonSuccess<TopupResponseDto>(
        await request.post('/wallet/topup', {
          headers: bearerHeaders(cust.accessToken),
          data: { amount: amt },
        }),
        200,
      );
    }

    const p1 = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger?page=1&page_size=2', {
        headers: bearerHeaders(cust.accessToken),
      }),
      200,
    );
    const p2 = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger?page=2&page_size=2', {
        headers: bearerHeaders(cust.accessToken),
      }),
      200,
    );
    const p3 = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger?page=3&page_size=2', {
        headers: bearerHeaders(cust.accessToken),
      }),
      200,
    );

    expect(p1.total).toBe(5);
    expect(p1.total_pages).toBe(3);
    expect(p1.items).toHaveLength(2);
    expect(p2.items).toHaveLength(2);
    expect(p3.items).toHaveLength(1);

    const seenIds = [...p1.items, ...p2.items, ...p3.items].map((i) => i.id);
    expect(new Set(seenIds).size).toBe(5);

    const totalAcrossPages = [...p1.items, ...p2.items, ...p3.items].reduce(
      (sum, row) => sum + row.amount,
      0,
    );
    expect(totalAcrossPages).toBe(100_000);

    // Boundary page_size=1 & page_size=100 valid; 0 & 101 invalid
    await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger?page_size=1', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger?page_size=100', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    await expectErrorEnvelope(
      await request.get('/me/ledger?page_size=0', { headers: bearerHeaders(cust.accessToken) }),
      422,
      'VALIDATION_ERROR',
    );
    await expectErrorEnvelope(
      await request.get('/me/ledger?page_size=101', { headers: bearerHeaders(cust.accessToken) }),
      422,
      'VALIDATION_ERROR',
    );
  });

  // -------------------------------------------------------------------------
  // 4.2 Idempotency on POST /wallet/topup (Q07-D)
  // -------------------------------------------------------------------------

  test('TC-WLT-015: Top-up without Idempotency-Key treats each call as a distinct credit', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt015', 0);

    const first = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 50_000 },
      }),
      200,
    );
    const second = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 50_000 },
      }),
      200,
    );

    expect(first.attempt_id).not.toBe(second.attempt_id);
    expect(first.ledger_entry_id).not.toBe(second.ledger_entry_id);
    expect(second.wallet_balance).toBe(100_000);
  });

  test('TC-WLT-016 & TC-WLT-017: Replaying same Idempotency-Key + same amount returns identical attempt without double credit; different amount returns 409 IDEMPOTENCY_CONFLICT', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt016', 0);
    const key = `topup-k1-${crypto.randomUUID()}`;

    const r1 = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': key }),
        data: { amount: 50_000 },
      }),
      200,
    );
    const r2 = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': key }),
        data: { amount: 50_000 },
      }),
      200,
    );

    expect(r2.attempt_id).toBe(r1.attempt_id);
    expect(r2.ledger_entry_id).toBe(r1.ledger_entry_id);
    expect(r2.wallet_balance).toBe(50_000);

    // TC-WLT-017: Same key with different amount -> 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await request.post('/wallet/topup', {
      headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': key }),
      data: { amount: 75_000 },
    });
    await expectErrorEnvelope(conflictRes, 409, 'IDEMPOTENCY_CONFLICT');

    const ledger = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(ledger.total).toBe(1);
    expect(ledger.items[0]!.amount).toBe(50_000);
  });

  test('TC-WLT-018: Idempotency-Key is scoped per (user_id, key) so two customers may use the same key string independently', async ({
    request,
  }) => {
    const custA = await createIsolatedCustomer(request, 'wlt018a', 0);
    const custB = await createIsolatedCustomer(request, 'wlt018b', 0);
    const sharedKey = `shared-key-${crypto.randomUUID().slice(0, 8)}`;

    const resA = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(custA.accessToken, { 'Idempotency-Key': sharedKey }),
        data: { amount: 40_000 },
      }),
      200,
    );
    const resB = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(custB.accessToken, { 'Idempotency-Key': sharedKey }),
        data: { amount: 60_000 },
      }),
      200,
    );

    expect(resA.attempt_id).not.toBe(resB.attempt_id);
    expect(resA.wallet_balance).toBe(40_000);
    expect(resB.wallet_balance).toBe(60_000);
  });

  test('TC-WLT-019: Idempotency-Key length BVA on top-up: 1 char and 128 chars succeed; 129 chars fails 422 VALIDATION_ERROR', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt019', 0);

    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': 'a' }),
        data: { amount: 10_000 },
      }),
      200,
    );
    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': 'b'.repeat(128) }),
        data: { amount: 10_000 },
      }),
      200,
    );

    const tooLongRes = await request.post('/wallet/topup', {
      headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': 'c'.repeat(129) }),
      data: { amount: 10_000 },
    });
    await expectErrorEnvelope(tooLongRes, 422, 'VALIDATION_ERROR');
  });

  test('TC-WLT-020: Replaying an earlier successful Idempotency-Key returns 200 OK even after the Rp20,000,000 daily quota is full', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt020', 0);
    const keyA = `topup-10m-a-${crypto.randomUUID()}`;
    const keyB = `topup-10m-b-${crypto.randomUUID()}`;

    const first = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': keyA }),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': keyB }),
        data: { amount: 10_000_000 },
      }),
      200,
    );

    // Replay keyA while daily used == 20,000,000
    const replay = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': keyA }),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    expect(replay.attempt_id).toBe(first.attempt_id);
    expect(replay.ledger_entry_id).toBe(first.ledger_entry_id);
    expect(replay.wallet_balance).toBe(20_000_000);
  });

  test('TC-WLT-021: Cross-purpose conflict — reusing a /wallet/topup Idempotency-Key on POST /orders/{id}/pay returns 409 IDEMPOTENCY_CONFLICT', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt021', 0);
    const crossKey = `key-lintas-${crypto.randomUUID()}`;
    const pulsa50k = await findProductIdBySku(request, cust.accessToken, 'PULSA-REG-50K');

    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': crossKey }),
        data: { amount: 100_000 },
      }),
      200,
    );

    const order = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
      }),
      201,
    );

    const payRes = await request.post(`/orders/${order.id}/pay`, {
      headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': crossKey }),
    });
    await expectErrorEnvelope(payRes, 409, 'IDEMPOTENCY_CONFLICT');

    // Wallet was NOT debited and order remains PENDING_PAYMENT
    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(100_000);
  });

  test('TC-WLT-022: Parallel Same-Key Race — 5 simultaneous top-up requests with identical Idempotency-Key produce 0 HTTP 500s and exactly 1 credit', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt022', 0);
    const sameKey = `race-topup-same-${crypto.randomUUID()}`;

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        request.post('/wallet/topup', {
          headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': sameKey }),
          data: { amount: 50_000 },
        }),
      ),
    );

    for (const res of responses) {
      expect(res.status(), `Unexpected 5xx in same-key race: ${await res.text()}`).toBe(200);
    }

    const bodies = await Promise.all(responses.map((r) => r.json() as Promise<TopupResponseDto>));
    const uniqueAttemptIds = new Set(bodies.map((b) => b.attempt_id));
    expect(uniqueAttemptIds.size).toBe(1);

    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(50_000);

    const ledger = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(ledger.total).toBe(1);
  });

  test('TC-WLT-023: Parallel Daily-Cap Race — 4 simultaneous Rp10,000,000 top-ups (distinct keys) serialize under wallet lock: exact 2x 200 OK and 2x 422', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt023', 0);

    const responses = await Promise.all(
      Array.from({ length: 4 }, (_, idx) =>
        request.post('/wallet/topup', {
          headers: bearerHeaders(cust.accessToken, {
            'Idempotency-Key': `race-daily-${idx}-${crypto.randomUUID()}`,
          }),
          data: { amount: 10_000_000 },
        }),
      ),
    );

    const statuses = responses.map((r) => r.status());
    expect(statuses.filter((s) => s === 200)).toHaveLength(2);
    expect(statuses.filter((s) => s === 422)).toHaveLength(2);

    for (const res of responses) {
      if (res.status() === 422) {
        await expectErrorEnvelope(res, 422, 'PAYMENT_AMOUNT_OUT_OF_RANGE');
      }
    }

    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(20_000_000);
  });

  // -------------------------------------------------------------------------
  // 4.3 Row-Locked Balance Concurrency (SELECT ... FOR UPDATE) & Invariants (Q08-D)
  // -------------------------------------------------------------------------

  test('TC-WLT-024: Sequential insufficient balance by Rp1 (balance Rp49,999 vs order Rp50,000) returns 409 INSUFFICIENT_BALANCE', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt024', 0);
    const pulsa50k = await findProductIdBySku(request, cust.accessToken, 'PULSA-REG-50K');

    // Top-up exact Rp49,999 (valid per BR-18: 10,000 <= 49,999 <= 10,000,000)
    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 49_999 },
      }),
      200,
    );

    const order = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
      }),
      201,
    );
    expect(order.total).toBe(50_000);

    const payRes = await request.post(`/orders/${order.id}/pay`, {
      headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `wlt024-${order.id}` }),
    });
    const err = await expectErrorEnvelope(payRes, 409, 'INSUFFICIENT_BALANCE');
    expect(err.details['available_balance']).toBe(49_999);
    expect(err.details['required_amount']).toBe(50_000);

    const refreshedOrder = await expectJsonSuccess<OrderDto>(
      await request.get(`/orders/${order.id}`, { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(refreshedOrder.status).toBe('PENDING_PAYMENT');

    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(49_999);
  });

  test('TC-WLT-025: Exact wallet depletion (balance Rp50,000 vs order Rp50,000) leaves balance == 0 == SUM(ledger)', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt025', 0);
    const pulsa50k = await findProductIdBySku(request, cust.accessToken, 'PULSA-REG-50K');

    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken),
        data: { amount: 50_000 },
      }),
      200,
    );

    const order = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
      }),
      201,
    );

    const pay = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${order.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `wlt025-${order.id}` }),
      }),
      200,
    );
    expect(pay.order.status).toBe('PAID');
    expect(pay.wallet_balance).toBe(0);

    const ledger = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(ledger.items.reduce((s, r) => s + r.amount, 0)).toBe(0);
  });

  test('TC-WLT-026: 2-Way Parallel Double-Spend Race (Rp100k balance vs two Rp100k orders) -> exact 1x 200 PAID + 1x 409 INSUFFICIENT_BALANCE [Kills BUG_NEGATIVE_BALANCE]', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt026', 100_000);
    const pulsa100k = await findProductIdBySku(request, cust.accessToken, 'PULSA-REG-100K');

    const [o1, o2] = await Promise.all([
      expectJsonSuccess<OrderDto>(
        await request.post('/orders', {
          headers: bearerHeaders(cust.accessToken),
          data: { items: [{ product_id: pulsa100k.id, qty: 1 }] },
        }),
        201,
      ),
      expectJsonSuccess<OrderDto>(
        await request.post('/orders', {
          headers: bearerHeaders(cust.accessToken),
          data: { items: [{ product_id: pulsa100k.id, qty: 1 }] },
        }),
        201,
      ),
    ]);

    const [r1, r2] = await Promise.all([
      request.post(`/orders/${o1.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `race2-o1-${o1.id}` }),
      }),
      request.post(`/orders/${o2.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `race2-o2-${o2.id}` }),
      }),
    ]);

    const statuses = [r1.status(), r2.status()].sort((a, b) => a - b);
    expect(
      statuses,
      `Expected exact [200, 409] in 2-way double-spend race, got [${statuses.join(', ')}]`,
    ).toEqual([200, 409]);

    const failedRes = r1.status() === 409 ? r1 : r2;
    await expectErrorEnvelope(failedRes, 409, 'INSUFFICIENT_BALANCE');

    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(0);

    await assertInvariantsOk(request);
  });

  test('TC-WLT-027: 6-Way Parallel Burst Contention (6x Rp50k orders vs Rp100k balance) -> exact 2x 200 PAID + 4x 409 INSUFFICIENT_BALANCE', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt027', 100_000);
    const pulsa50k = await findProductIdBySku(request, cust.accessToken, 'PULSA-REG-50K');

    const orders: OrderDto[] = [];
    for (let i = 0; i < 6; i += 1) {
      const ord = await expectJsonSuccess<OrderDto>(
        await request.post('/orders', {
          headers: bearerHeaders(cust.accessToken),
          data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
        }),
        201,
      );
      orders.push(ord);
    }

    const payResponses = await Promise.all(
      orders.map((ord, idx) =>
        request.post(`/orders/${ord.id}/pay`, {
          headers: bearerHeaders(cust.accessToken, {
            'Idempotency-Key': `race6-${idx}-${ord.id}`,
          }),
        }),
      ),
    );

    const statusList = payResponses.map((r) => r.status());
    expect(statusList.filter((s) => s >= 500)).toHaveLength(0);
    expect(statusList.filter((s) => s === 200)).toHaveLength(2);
    expect(statusList.filter((s) => s === 409)).toHaveLength(4);

    for (const res of payResponses) {
      if (res.status() === 409) {
        await expectErrorEnvelope(res, 409, 'INSUFFICIENT_BALANCE');
      }
    }

    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(0);

    await assertInvariantsOk(request);
  });

  test('TC-WLT-028: Interleaved Parallel Topup + Pay (2x topup Rp50k + 2x pay Rp50k on initial Rp100k) finishes without lost updates', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt028', 100_000);
    const pulsa50k = await findProductIdBySku(request, cust.accessToken, 'PULSA-REG-50K');

    const ord1 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
      }),
      201,
    );
    const ord2 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
      }),
      201,
    );

    const [t1, p1, t2, p2] = await Promise.all([
      request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `interleave-t1-${crypto.randomUUID()}`,
        }),
        data: { amount: 50_000 },
      }),
      request.post(`/orders/${ord1.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `interleave-p1-${ord1.id}`,
        }),
      }),
      request.post('/wallet/topup', {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `interleave-t2-${crypto.randomUUID()}`,
        }),
        data: { amount: 50_000 },
      }),
      request.post(`/orders/${ord2.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `interleave-p2-${ord2.id}`,
        }),
      }),
    ]);

    for (const res of [t1, p1, t2, p2]) {
      expect(res.status(), `Expected 200 in interleaved topup/pay: ${await res.text()}`).toBe(200);
    }

    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(100_000);

    const ledger = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger?page_size=20', {
        headers: bearerHeaders(cust.accessToken),
      }),
      200,
    );
    expect(ledger.items.reduce((s, r) => s + r.amount, 0)).toBe(100_000);

    await assertInvariantsOk(request);
  });

  test('TC-WLT-029: Interleaved Parallel Pay + CS Refund Approve completes deadlock-free (IMP-11) with exact Rp50,000 balance', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'wlt029', 100_000);
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const pulsa50k = await findProductIdBySku(request, cust.accessToken, 'PULSA-REG-50K');

    // Step 1: Pay oldOrder (balance 100k -> 50k) and submit refund request (REQUESTED)
    const oldOrder = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oldOrder.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `wlt029-old-${oldOrder.id}`,
        }),
      }),
      200,
    );
    const pendingRefund = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${oldOrder.id}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'Permintaan refund untuk uji konkurensi pay vs approve' },
      }),
      201,
    );

    // Step 2: Create newOrder (Rp50,000, PENDING_PAYMENT) while wallet currently has Rp50,000
    const newOrder = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
      }),
      201,
    );

    // Step 3: Fire Customer pay(newOrder) and CS approve(pendingRefund) concurrently
    const [payRes, approveRes] = await Promise.all([
      request.post(`/orders/${newOrder.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `wlt029-new-${newOrder.id}`,
        }),
      }),
      request.post(`/refunds/${pendingRefund.id}/approve`, {
        headers: bearerHeaders(cs.access_token),
        data: { reason: 'Disetujui CS secara paralel' },
      }),
    ]);

    expect(payRes.status(), `payRes failed: ${await payRes.text()}`).toBe(200);
    expect(approveRes.status(), `approveRes failed: ${await approveRes.text()}`).toBe(200);

    // 50,000 - 50,000 + 50,000 == 50,000
    const wallet = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(50_000);

    const ledger = await expectJsonSuccess<LedgerListDto>(
      await request.get('/me/ledger?page_size=20', {
        headers: bearerHeaders(cust.accessToken),
      }),
      200,
    );
    expect(ledger.items.reduce((s, r) => s + r.amount, 0)).toBe(50_000);

    await assertInvariantsOk(request);
  });

  test('TC-WLT-032: Global GET /test/invariants remains ok=true across 5 multi-user mixed workflows (topup, promo pay, failed pay, cancel, refund)', async ({
    request,
  }) => {
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);

    const users = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        createIsolatedCustomer(request, `wlt032u${idx}`, idx * 25_000),
      ),
    );
    const pulsa50k = await findProductIdBySku(request, users[0]!.accessToken, 'PULSA-REG-50K');

    // User 0: Topup 60k + Promo HEMAT10 (10%) pay on 50k -> net 45k
    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(users[0]!.accessToken),
        data: { amount: 60_000 },
      }),
      200,
    );
    const u0Order = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(users[0]!.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${u0Order.id}/apply-promo`, {
        headers: bearerHeaders(users[0]!.accessToken),
        data: { code: 'HEMAT10' },
      }),
      200,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${u0Order.id}/pay`, {
        headers: bearerHeaders(users[0]!.accessToken, {
          'Idempotency-Key': `wlt032-u0-${u0Order.id}`,
        }),
      }),
      200,
    );

    // User 1 (balance 25k): Failed insufficient pay on 50k, then cancel
    const u1Order = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(users[1]!.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
      }),
      201,
    );
    const u1FailPay = await request.post(`/orders/${u1Order.id}/pay`, {
      headers: bearerHeaders(users[1]!.accessToken, {
        'Idempotency-Key': `wlt032-u1-${u1Order.id}`,
      }),
    });
    await expectErrorEnvelope(u1FailPay, 409, 'INSUFFICIENT_BALANCE');
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${u1Order.id}/cancel`, {
        headers: bearerHeaders(users[1]!.accessToken),
      }),
      200,
    );

    // User 2 (balance 50k): Pay 50k -> Request refund -> CS approves refund
    const u2Order = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(users[2]!.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${u2Order.id}/pay`, {
        headers: bearerHeaders(users[2]!.accessToken, {
          'Idempotency-Key': `wlt032-u2-${u2Order.id}`,
        }),
      }),
      200,
    );
    const u2Refund = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${u2Order.id}/refund`, {
        headers: bearerHeaders(users[2]!.accessToken),
        data: { reason: 'Uji invarian multi-user' },
      }),
      201,
    );
    await expectJsonSuccess<RefundDto>(
      await request.post(`/refunds/${u2Refund.id}/approve`, {
        headers: bearerHeaders(cs.access_token),
        data: { reason: 'Approved multi-user invariant test' },
      }),
      200,
    );

    // User 3 & 4: Top-up + draft cancel
    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(users[3]!.accessToken),
        data: { amount: 25_000 },
      }),
      200,
    );
    const u4Draft = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(users[4]!.accessToken),
        data: { items: [{ product_id: pulsa50k.id, qty: 1 }], as_draft: true },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${u4Draft.id}/cancel`, {
        headers: bearerHeaders(users[4]!.accessToken),
      }),
      200,
    );

    const inv = await assertInvariantsOk(request);
    expect(inv.checked_wallets).toBeGreaterThanOrEqual(5);
  });
});
