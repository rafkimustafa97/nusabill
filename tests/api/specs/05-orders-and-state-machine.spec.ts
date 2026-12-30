import crypto from 'node:crypto';
import { APIRequestContext, expect, test } from '@playwright/test';
import {
  bearerHeaders,
  expectErrorEnvelope,
  expectJsonSuccess,
  loginUser,
} from '../helpers/api-client';
import { TEST_ENV } from '../helpers/env';
import {
  assertInvariantsOk,
  OrderStatusLiteral,
  seedScenario,
} from '../helpers/test-hooks';

interface OrderItemDto {
  id: string;
  product_id: string;
  qty: number;
  unit_price: number;
  line_total: number;
}

interface OrderDto {
  id: string;
  user_id: string;
  created_by: string;
  status: OrderStatusLiteral;
  subtotal: number;
  discount: number;
  total: number;
  promo_id: string | null;
  expires_at: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
  items: OrderItemDto[];
}

interface OrderListDto {
  items: OrderDto[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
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

interface WalletDto {
  id: string;
  user_id: string;
  balance: number;
}

interface ProductListDto {
  items: Array<{ id: string; sku: string; price: number }>;
}

const ALL_ORDER_STATUSES: readonly OrderStatusLiteral[] = [
  'DRAFT',
  'PENDING_PAYMENT',
  'PAID',
  'PROCESSING',
  'COMPLETED',
  'CANCELLED',
  'EXPIRED',
  'REFUND_REQUESTED',
  'REFUNDED',
  'REFUND_REJECTED',
];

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

async function getProductsBySkuMap(
  ctx: APIRequestContext,
  accessToken: string,
  skus: string[],
): Promise<Record<string, { id: string; price: number }>> {
  const res = await ctx.get('/products?page_size=100', {
    headers: bearerHeaders(accessToken),
  });
  const body = await expectJsonSuccess<ProductListDto>(res, 200);
  const map: Record<string, { id: string; price: number }> = {};
  for (const sku of skus) {
    const found = body.items.find((p) => p.sku === sku);
    expect(found, `Expected seeded SKU ${sku} to exist`).toBeDefined();
    map[sku] = { id: found!.id, price: found!.price };
  }
  return map;
}

async function seedOrdersAcrossStatuses(
  ctx: APIRequestContext,
  customerEmail: string,
  statuses: readonly OrderStatusLiteral[],
  sku = 'PULSA-REG-50K',
): Promise<Record<OrderStatusLiteral, string>> {
  const seeded = await seedScenario(ctx, {
    orders: statuses.map((st) => ({
      customer_email: customerEmail,
      items: [{ sku, qty: 1 }],
      status: st,
    })),
  });
  const byStatus = {} as Record<OrderStatusLiteral, string>;
  for (const ord of seeded.orders) {
    byStatus[ord.status] = ord.id;
  }
  return byStatus;
}

test.describe('Module 5 — Order Creation, Price Integrity, & 10x10 State Machine (Q09-D & Q10-D)', () => {
  // -------------------------------------------------------------------------
  // 5.1 Order Creation, Anti-Price-Tampering, Duplicate Line Merge & customer_id Matrix (Q09-D)
  // -------------------------------------------------------------------------

  test('TC-ORD-001: Default POST /orders creates PENDING_PAYMENT order with expires_at == created_at + 900s and user_id == created_by', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord001', 0);
    const skus = await getProductsBySkuMap(request, cust.accessToken, ['PULSA-REG-50K']);

    const order = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['PULSA-REG-50K']!.id, qty: 2 }] },
      }),
      201,
    );

    expect(order.status).toBe('PENDING_PAYMENT');
    expect(order.subtotal).toBe(100_000);
    expect(order.discount).toBe(0);
    expect(order.total).toBe(100_000);
    expect(order.user_id).toBe(cust.userId);
    expect(order.created_by).toBe(cust.userId);
    expect(order.expires_at).not.toBeNull();

    const deltaSeconds = Math.round(
      (Date.parse(order.expires_at!) - Date.parse(order.created_at)) / 1000,
    );
    expect(deltaSeconds).toBe(900);
  });

  test('TC-ORD-002: POST /orders with as_draft=true creates DRAFT order with expires_at=null', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord002', 0);
    const skus = await getProductsBySkuMap(request, cust.accessToken, ['DATA-HARIAN-1GB']);

    const order = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: {
          items: [{ product_id: skus['DATA-HARIAN-1GB']!.id, qty: 1 }],
          as_draft: true,
        },
      }),
      201,
    );

    expect(order.status).toBe('DRAFT');
    expect(order.expires_at).toBeNull();
    expect(order.total).toBe(8_000);
  });

  test('TC-ORD-003: Anti-Price-Tampering (IMP-06) — client-supplied unit_price=1 and price=0 are completely ignored in favor of server DB price', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord003', 0);
    const skus = await getProductsBySkuMap(request, cust.accessToken, ['VOUCHER-BELANJA-500K']);

    const order = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: {
          items: [
            {
              product_id: skus['VOUCHER-BELANJA-500K']!.id,
              qty: 1,
              unit_price: 1,
              price: 0,
            },
          ],
        },
      }),
      201,
    );

    expect(order.items).toHaveLength(1);
    expect(order.items[0]!.unit_price).toBe(500_000);
    expect(order.items[0]!.line_total).toBe(500_000);
    expect(order.subtotal).toBe(500_000);
    expect(order.total).toBe(500_000);
  });

  test('TC-ORD-004: Duplicate product_id rows in POST /orders are merged into 1 order_items row with summed qty', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord004', 0);
    const skus = await getProductsBySkuMap(request, cust.accessToken, ['PULSA-REG-10K']);

    const order = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: {
          items: [
            { product_id: skus['PULSA-REG-10K']!.id, qty: 2 },
            { product_id: skus['PULSA-REG-10K']!.id, qty: 3 },
          ],
        },
      }),
      201,
    );

    expect(order.items).toHaveLength(1);
    expect(order.items[0]!.qty).toBe(5);
    expect(order.items[0]!.unit_price).toBe(11_500);
    expect(order.subtotal).toBe(57_500);
    expect(order.total).toBe(57_500);
  });

  test('TC-ORD-005: Multi-item cart across 3 categories calculates exact subtotal = SUM(qty * unit_price)', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord005', 0);
    const skus = await getProductsBySkuMap(request, cust.accessToken, [
      'DATA-HARIAN-1GB',
      'PULSA-REG-10K',
      'VOUCHER-PLN-20K',
    ]);

    const order = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: {
          items: [
            { product_id: skus['DATA-HARIAN-1GB']!.id, qty: 3 }, // 24,000
            { product_id: skus['PULSA-REG-10K']!.id, qty: 2 }, // 23,000
            { product_id: skus['VOUCHER-PLN-20K']!.id, qty: 1 }, // 21,500
          ],
        },
      }),
      201,
    );

    expect(order.items).toHaveLength(3);
    expect(order.subtotal).toBe(68_500);
    expect(order.total).toBe(68_500);
  });

  test('TC-ORD-006: Order items & qty BVA rejects empty items[], qty=0, qty=-1, float qty=1.5, qty=10001, and >100 items with 422 VALIDATION_ERROR', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord006', 0);
    const skus = await getProductsBySkuMap(request, cust.accessToken, ['PULSA-REG-10K']);
    const pid = skus['PULSA-REG-10K']!.id;

    for (const invalidPayload of [
      { items: [] },
      { items: [{ product_id: pid, qty: 0 }] },
      { items: [{ product_id: pid, qty: -1 }] },
      { items: [{ product_id: pid, qty: 1.5 }] },
      { items: [{ product_id: pid, qty: 10_001 }] },
      { items: Array.from({ length: 101 }, () => ({ product_id: pid, qty: 1 })) },
    ]) {
      const res = await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: invalidPayload,
      });
      await expectErrorEnvelope(res, 422, 'VALIDATION_ERROR');
    }
  });

  test('TC-ORD-007: CUSTOMER is forbidden (403 FORBIDDEN) from passing customer_id — whether another user ID or their own ID (IMP-07)', async ({
    request,
  }) => {
    const custA = await createIsolatedCustomer(request, 'ord007a', 0);
    const custB = await createIsolatedCustomer(request, 'ord007b', 0);
    const skus = await getProductsBySkuMap(request, custA.accessToken, ['PULSA-REG-10K']);
    const pid = skus['PULSA-REG-10K']!.id;

    for (const cid of [custB.userId, custA.userId]) {
      const res = await request.post('/orders', {
        headers: bearerHeaders(custA.accessToken),
        data: {
          customer_id: cid,
          items: [{ product_id: pid, qty: 1 }],
        },
      });
      await expectErrorEnvelope(res, 403, 'FORBIDDEN');
    }
  });

  test('TC-ORD-008, TC-ORD-009, TC-ORD-010 & TC-ORD-011: CS/ADMIN on-behalf customer_id matrix (valid CUSTOMER 201, missing 422, non-existent/staff 404, SUSPENDED 403)', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord008', 0);
    const seededExtra = await seedScenario(request, {
      users: [
        {
          key: 'cs2',
          email: `ord008.cs2.${crypto.randomUUID().slice(0, 8)}@nusabill.test`,
          role: 'CS',
          status: 'ACTIVE',
        },
        {
          key: 'susp',
          email: `ord008.susp.${crypto.randomUUID().slice(0, 8)}@nusabill.test`,
          role: 'CUSTOMER',
          status: 'SUSPENDED',
        },
      ],
    });
    const cs2Id = seededExtra.users.find((u) => u.key === 'cs2')!.id;
    const suspendedId = seededExtra.users.find((u) => u.key === 'susp')!.id;

    const csTokens = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const adminTokens = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const csMe = await expectJsonSuccess<{ id: string }>(
      await request.get('/me', { headers: bearerHeaders(csTokens.access_token) }),
      200,
    );
    const adminMe = await expectJsonSuccess<{ id: string }>(
      await request.get('/me', { headers: bearerHeaders(adminTokens.access_token) }),
      200,
    );
    const skus = await getProductsBySkuMap(request, cust.accessToken, ['PULSA-REG-25K']);
    const pid = skus['PULSA-REG-25K']!.id;

    // TC-ORD-008: CS & ADMIN create on-behalf orders -> user_id == cust.userId, created_by == staff.id
    const csOrder = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(csTokens.access_token),
        data: { customer_id: cust.userId, items: [{ product_id: pid, qty: 1 }] },
      }),
      201,
    );
    expect(csOrder.user_id).toBe(cust.userId);
    expect(csOrder.created_by).toBe(csMe.id);

    const adminOrder = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(adminTokens.access_token),
        data: { customer_id: cust.userId, items: [{ product_id: pid, qty: 1 }] },
      }),
      201,
    );
    expect(adminOrder.user_id).toBe(cust.userId);
    expect(adminOrder.created_by).toBe(adminMe.id);

    // TC-ORD-009: CS/ADMIN omitting customer_id -> 422 VALIDATION_ERROR
    for (const token of [csTokens.access_token, adminTokens.access_token]) {
      await expectErrorEnvelope(
        await request.post('/orders', {
          headers: bearerHeaders(token),
          data: { items: [{ product_id: pid, qty: 1 }] },
        }),
        422,
        'VALIDATION_ERROR',
      );
    }

    // TC-ORD-010: Non-existent UUID or staff CS/ADMIN target -> 404 NOT_FOUND
    for (const invalidTargetId of [crypto.randomUUID(), cs2Id]) {
      await expectErrorEnvelope(
        await request.post('/orders', {
          headers: bearerHeaders(csTokens.access_token),
          data: { customer_id: invalidTargetId, items: [{ product_id: pid, qty: 1 }] },
        }),
        404,
        'NOT_FOUND',
      );
    }

    // TC-ORD-011: Target CUSTOMER is SUSPENDED -> 403 FORBIDDEN
    await expectErrorEnvelope(
      await request.post('/orders', {
        headers: bearerHeaders(csTokens.access_token),
        data: { customer_id: suspendedId, items: [{ product_id: pid, qty: 1 }] },
      }),
      403,
      'FORBIDDEN',
    );
  });

  test('TC-ORD-012, TC-ORD-013 & TC-ORD-014: POST /orders Idempotency-Key replay, payload mismatch 409, 4-way parallel race, and cross-user isolation', async ({
    request,
  }) => {
    const custA = await createIsolatedCustomer(request, 'ord012a', 0);
    const custB = await createIsolatedCustomer(request, 'ord012b', 0);
    const skus = await getProductsBySkuMap(request, custA.accessToken, ['PULSA-REG-25K']);
    const pid = skus['PULSA-REG-25K']!.id;

    // TC-ORD-012: Replay same key + same payload returns identical order ID
    const key1 = `ord-k1-${crypto.randomUUID()}`;
    const o1 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(custA.accessToken, { 'Idempotency-Key': key1 }),
        data: { items: [{ product_id: pid, qty: 1 }] },
      }),
      201,
    );
    const o2 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(custA.accessToken, { 'Idempotency-Key': key1 }),
        data: { items: [{ product_id: pid, qty: 1 }] },
      }),
      201,
    );
    expect(o2.id).toBe(o1.id);

    // TC-ORD-013: Same key with different qty OR different as_draft -> 409 IDEMPOTENCY_CONFLICT
    await expectErrorEnvelope(
      await request.post('/orders', {
        headers: bearerHeaders(custA.accessToken, { 'Idempotency-Key': key1 }),
        data: { items: [{ product_id: pid, qty: 2 }] },
      }),
      409,
      'IDEMPOTENCY_CONFLICT',
    );
    await expectErrorEnvelope(
      await request.post('/orders', {
        headers: bearerHeaders(custA.accessToken, { 'Idempotency-Key': key1 }),
        data: { items: [{ product_id: pid, qty: 1 }], as_draft: true },
      }),
      409,
      'IDEMPOTENCY_CONFLICT',
    );

    // TC-ORD-014: 4-way parallel race on same key + cross-user isolation
    const raceKey = `ord-race-${crypto.randomUUID().slice(0, 8)}`;
    const raceRes = await Promise.all(
      Array.from({ length: 4 }, () =>
        request.post('/orders', {
          headers: bearerHeaders(custA.accessToken, { 'Idempotency-Key': raceKey }),
          data: { items: [{ product_id: pid, qty: 1 }] },
        }),
      ),
    );
    for (const r of raceRes) {
      expect(r.status(), `Unexpected non-201 in parallel order idempotency: ${await r.text()}`).toBe(
        201,
      );
    }
    const raceBodies = await Promise.all(raceRes.map((r) => r.json() as Promise<OrderDto>));
    expect(new Set(raceBodies.map((b) => b.id)).size).toBe(1);
    const custAList = await expectJsonSuccess<OrderListDto>(
      await request.get('/orders', { headers: bearerHeaders(custA.accessToken) }),
      200,
    );
    // Only 2 orders total for custA: o1 (key1) and 1 winner for raceKey
    expect(custAList.total).toBe(2);

    // Customer B reuses the exact same raceKey -> creates B's own independent order
    const ordB = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(custB.accessToken, { 'Idempotency-Key': raceKey }),
        data: { items: [{ product_id: pid, qty: 1 }] },
      }),
      201,
    );
    expect(ordB.user_id).toBe(custB.userId);
  });

  test('TC-ORD-015 & TC-ORD-016: GET /orders filters (status, date_from..date_to, customer_id by CS, pagination) and negative validations (inverted dates 422, CUSTOMER filtering other user 403)', async ({
    request,
  }) => {
    const custA = await createIsolatedCustomer(request, 'ord015a', 150_000);
    const custB = await createIsolatedCustomer(request, 'ord015b', 0);
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);

    await seedOrdersAcrossStatuses(request, custA.email, ['DRAFT', 'PAID', 'CANCELLED']);

    // Filter by status=PAID
    const paidList = await expectJsonSuccess<OrderListDto>(
      await request.get('/orders?status=PAID', { headers: bearerHeaders(custA.accessToken) }),
      200,
    );
    expect(paidList.total).toBe(1);
    expect(paidList.items[0]!.status).toBe('PAID');

    // CS filters by customer_id
    const csFiltered = await expectJsonSuccess<OrderListDto>(
      await request.get(
        `/orders?customer_id=${custA.userId}&date_from=2020-01-01T00:00:00Z&date_to=2035-12-31T23:59:59Z`,
        { headers: bearerHeaders(cs.access_token) },
      ),
      200,
    );
    expect(csFiltered.total).toBe(3);
    expect(csFiltered.items.every((o) => o.user_id === custA.userId)).toBe(true);

    // TC-ORD-016: Inverted date_from > date_to -> 422 VALIDATION_ERROR
    await expectErrorEnvelope(
      await request.get(
        '/orders?date_from=2026-12-31T00:00:00Z&date_to=2026-12-01T00:00:00Z',
        { headers: bearerHeaders(custA.accessToken) },
      ),
      422,
      'VALIDATION_ERROR',
    );

    // TC-ORD-016: CUSTOMER filtering another customer's orders -> 403 FORBIDDEN (BR-07)
    await expectErrorEnvelope(
      await request.get(`/orders?customer_id=${custB.userId}`, {
        headers: bearerHeaders(custA.accessToken),
      }),
      403,
      'FORBIDDEN',
    );
  });

  // -------------------------------------------------------------------------
  // 5.2 Complete 10x10 OrderStatus Transition Matrix — 11 Legal + Forbidden HTTP Proof (Q10-D)
  //     (Note: TC-ORD-021 PENDING_PAYMENT -> EXPIRED is executed in 05-order-expiry-window.serial.spec.ts
  //      and TC-ORD-041 100-cell unit matrix proof runs in backend/tests/test_stage_b_defense_proofs.py)
  // -------------------------------------------------------------------------

  test('TC-ORD-017 & TC-ORD-018: Legal Transitions #1 (DRAFT -> PENDING_PAYMENT via /submit) and #2 (DRAFT -> CANCELLED via /cancel)', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord017', 0);
    const skus = await getProductsBySkuMap(request, cust.accessToken, ['PULSA-REG-25K']);
    const pid = skus['PULSA-REG-25K']!.id;

    // #1 DRAFT -> PENDING_PAYMENT
    const d1 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pid, qty: 1 }], as_draft: true },
      }),
      201,
    );
    const submitted = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${d1.id}/submit`, {
        headers: bearerHeaders(cust.accessToken),
      }),
      200,
    );
    expect(submitted.status).toBe('PENDING_PAYMENT');
    expect(submitted.expires_at).not.toBeNull();

    // #2 DRAFT -> CANCELLED
    const d2 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pid, qty: 1 }], as_draft: true },
      }),
      201,
    );
    const cancelled = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${d2.id}/cancel`, {
        headers: bearerHeaders(cust.accessToken),
      }),
      200,
    );
    expect(cancelled.status).toBe('CANCELLED');
  });

  test('TC-ORD-019, TC-ORD-020, TC-ORD-022..027: Legal Transitions #3, #4, and #6..#11 across Payment, Cancellation, Fulfillment, and Refund Approval/Rejection', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord019', 300_000);
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const skus = await getProductsBySkuMap(request, cust.accessToken, ['PULSA-REG-50K']);
    const pid = skus['PULSA-REG-50K']!.id;

    // #4 PENDING_PAYMENT -> CANCELLED (TC-ORD-020)
    const oCancel = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pid, qty: 1 }] },
      }),
      201,
    );
    const cancelled = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oCancel.id}/cancel`, {
        headers: bearerHeaders(cust.accessToken),
      }),
      200,
    );
    expect(cancelled.status).toBe('CANCELLED');

    // #3 PENDING_PAYMENT -> PAID (TC-ORD-019) -> #8 PAID -> REFUND_REQUESTED (TC-ORD-024) -> #10 REFUND_REQUESTED -> REFUNDED (TC-ORD-026)
    const oPaidRefundApprove = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pid, qty: 1 }] },
      }),
      201,
    );
    const pay1 = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oPaidRefundApprove.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `ord019-pay1-${oPaidRefundApprove.id}`,
        }),
      }),
      200,
    );
    expect(pay1.order.status).toBe('PAID');
    expect(pay1.order.paid_at).not.toBeNull();
    // Invoice exists
    const invRes = await request.get(`/orders/${oPaidRefundApprove.id}/invoice`, {
      headers: bearerHeaders(cust.accessToken),
    });
    expect(invRes.status()).toBe(200);

    const req1 = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${oPaidRefundApprove.id}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'Refund dari status PAID' },
      }),
      201,
    );
    expect(req1.status).toBe('REQUESTED');
    expect(
      (
        await expectJsonSuccess<OrderDto>(
          await request.get(`/orders/${oPaidRefundApprove.id}`, {
            headers: bearerHeaders(cust.accessToken),
          }),
          200,
        )
      ).status,
    ).toBe('REFUND_REQUESTED');

    await expectJsonSuccess<RefundDto>(
      await request.post(`/refunds/${req1.id}/approve`, {
        headers: bearerHeaders(cs.access_token),
        data: { reason: 'Disetujui CS' },
      }),
      200,
    );
    expect(
      (
        await expectJsonSuccess<OrderDto>(
          await request.get(`/orders/${oPaidRefundApprove.id}`, {
            headers: bearerHeaders(cust.accessToken),
          }),
          200,
        )
      ).status,
    ).toBe('REFUNDED');

    // #6 PAID -> PROCESSING (TC-ORD-022) -> #7 PROCESSING -> COMPLETED (TC-ORD-023) -> #9 COMPLETED -> REFUND_REQUESTED (TC-ORD-025) -> #11 REFUND_REQUESTED -> REFUND_REJECTED (TC-ORD-027)
    const oFullFlow = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: pid, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oFullFlow.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `ord019-pay2-${oFullFlow.id}`,
        }),
      }),
      200,
    );

    const processing = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oFullFlow.id}/status`, {
        headers: bearerHeaders(cs.access_token),
        data: { status: 'PROCESSING' },
      }),
      200,
    );
    expect(processing.status).toBe('PROCESSING');

    const completed = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oFullFlow.id}/status`, {
        headers: bearerHeaders(cs.access_token),
        data: { status: 'COMPLETED' },
      }),
      200,
    );
    expect(completed.status).toBe('COMPLETED');

    const req2 = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${oFullFlow.id}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'Refund dari status COMPLETED' },
      }),
      201,
    );
    await expectJsonSuccess<RefundDto>(
      await request.post(`/refunds/${req2.id}/reject`, {
        headers: bearerHeaders(cs.access_token),
        data: { reason: 'Produk sudah terpakai' },
      }),
      200,
    );
    expect(
      (
        await expectJsonSuccess<OrderDto>(
          await request.get(`/orders/${oFullFlow.id}`, {
            headers: bearerHeaders(cust.accessToken),
          }),
          200,
        )
      ).status,
    ).toBe('REFUND_REJECTED');
  });

  test('TC-ORD-028: Negative Skip-State PAID -> COMPLETED directly is rejected with 409 INVALID_STATE_TRANSITION [Kills BUG_STATE_SKIP]', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord028', 100_000);
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const seeded = await seedOrdersAcrossStatuses(request, cust.email, ['PAID']);

    const skipRes = await request.post(`/orders/${seeded.PAID}/status`, {
      headers: bearerHeaders(cs.access_token),
      data: { status: 'COMPLETED' },
    });
    await expectErrorEnvelope(skipRes, 409, 'INVALID_STATE_TRANSITION');

    const unchanged = await expectJsonSuccess<OrderDto>(
      await request.get(`/orders/${seeded.PAID}`, { headers: bearerHeaders(cs.access_token) }),
      200,
    );
    expect(unchanged.status).toBe('PAID');
  });

  test('TC-ORD-029, TC-ORD-030 & TC-ORD-037: Negative Fulfillment (/status) from unpaid, backward/self, and terminal/refund states all return 409 INVALID_STATE_TRANSITION', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord029', 0);
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const byStatus = await seedOrdersAcrossStatuses(request, cust.email, ALL_ORDER_STATUSES);

    // TC-ORD-029: DRAFT & PENDING_PAYMENT -> PROCESSING / COMPLETED (4 combos)
    for (const st of ['DRAFT', 'PENDING_PAYMENT'] as const) {
      for (const target of ['PROCESSING', 'COMPLETED'] as const) {
        await expectErrorEnvelope(
          await request.post(`/orders/${byStatus[st]}/status`, {
            headers: bearerHeaders(admin.access_token),
            data: { status: target },
          }),
          409,
          'INVALID_STATE_TRANSITION',
        );
      }
    }

    // TC-ORD-030: PROCESSING -> PROCESSING & COMPLETED -> PROCESSING/COMPLETED (3 combos)
    await expectErrorEnvelope(
      await request.post(`/orders/${byStatus.PROCESSING}/status`, {
        headers: bearerHeaders(admin.access_token),
        data: { status: 'PROCESSING' },
      }),
      409,
      'INVALID_STATE_TRANSITION',
    );
    for (const target of ['PROCESSING', 'COMPLETED'] as const) {
      await expectErrorEnvelope(
        await request.post(`/orders/${byStatus.COMPLETED}/status`, {
          headers: bearerHeaders(admin.access_token),
          data: { status: target },
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
    }

    // TC-ORD-037: CANCELLED, EXPIRED, REFUND_REQUESTED, REFUNDED, REFUND_REJECTED -> PROCESSING / COMPLETED (10 combos)
    for (const st of [
      'CANCELLED',
      'EXPIRED',
      'REFUND_REQUESTED',
      'REFUNDED',
      'REFUND_REJECTED',
    ] as const) {
      for (const target of ['PROCESSING', 'COMPLETED'] as const) {
        await expectErrorEnvelope(
          await request.post(`/orders/${byStatus[st]}/status`, {
            headers: bearerHeaders(admin.access_token),
            data: { status: target },
          }),
          409,
          'INVALID_STATE_TRANSITION',
        );
      }
    }
  });

  test('TC-ORD-031, TC-ORD-032 & TC-ORD-033: Negative /pay (9 non-PENDING_PAYMENT states), /submit (9 non-DRAFT states), and /cancel (8 post-paid/terminal states) return 409 INVALID_STATE_TRANSITION', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord031', 200_000);
    const byStatus = await seedOrdersAcrossStatuses(request, cust.email, ALL_ORDER_STATUSES);

    // Snapshot wallet balance AFTER seeding all 10 states (seeding a REFUNDED order credits +total back to wallet)
    const walletBefore = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );

    // TC-ORD-031: /pay on all 9 states != PENDING_PAYMENT
    for (const st of ALL_ORDER_STATUSES) {
      if (st === 'PENDING_PAYMENT') continue;
      await expectErrorEnvelope(
        await request.post(`/orders/${byStatus[st]}/pay`, {
          headers: bearerHeaders(cust.accessToken, {
            'Idempotency-Key': `neg-pay-${st}-${crypto.randomUUID()}`,
          }),
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
    }

    // TC-ORD-032: /submit on all 9 states != DRAFT
    for (const st of ALL_ORDER_STATUSES) {
      if (st === 'DRAFT') continue;
      await expectErrorEnvelope(
        await request.post(`/orders/${byStatus[st]}/submit`, {
          headers: bearerHeaders(cust.accessToken),
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
    }

    // TC-ORD-033: /cancel on all 8 post-paid/terminal states (not DRAFT or PENDING_PAYMENT)
    for (const st of ALL_ORDER_STATUSES) {
      if (st === 'DRAFT' || st === 'PENDING_PAYMENT') continue;
      await expectErrorEnvelope(
        await request.post(`/orders/${byStatus[st]}/cancel`, {
          headers: bearerHeaders(cust.accessToken),
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
    }

    const walletAfter = await expectJsonSuccess<WalletDto>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(walletAfter.balance).toBe(walletBefore.balance);
  });

  test('TC-ORD-034, TC-ORD-035 & TC-ORD-036: Negative /refund (5 non-refundable states + final REFUNDED/REFUND_REJECTED -> 409 INVALID_STATE_TRANSITION; REFUND_REQUESTED -> 409 REFUND_ALREADY_EXISTS) and negative apply/remove promo on 8 post-paid/terminal states', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord034', 0);
    const byStatus = await seedOrdersAcrossStatuses(request, cust.email, ALL_ORDER_STATUSES);

    // TC-ORD-034: /refund on DRAFT, PENDING_PAYMENT, PROCESSING, CANCELLED, EXPIRED -> 409 INVALID_STATE_TRANSITION
    for (const st of [
      'DRAFT',
      'PENDING_PAYMENT',
      'PROCESSING',
      'CANCELLED',
      'EXPIRED',
    ] as const) {
      await expectErrorEnvelope(
        await request.post(`/orders/${byStatus[st]}/refund`, {
          headers: bearerHeaders(cust.accessToken),
          data: { reason: `Uji negatif refund dari ${st}` },
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
    }

    // TC-ORD-035: REFUNDED & REFUND_REJECTED are terminal (409 INVALID_STATE_TRANSITION); REFUND_REQUESTED returns 409 REFUND_ALREADY_EXISTS
    for (const finalSt of ['REFUNDED', 'REFUND_REJECTED'] as const) {
      await expectErrorEnvelope(
        await request.post(`/orders/${byStatus[finalSt]}/refund`, {
          headers: bearerHeaders(cust.accessToken),
          data: { reason: `Uji ulang refund pada ${finalSt}` },
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
    }
    await expectErrorEnvelope(
      await request.post(`/orders/${byStatus.REFUND_REQUESTED}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'Uji duplikat refund aktif' },
      }),
      409,
      'REFUND_ALREADY_EXISTS',
    );

    // TC-ORD-036: apply-promo & DELETE /promo on 8 post-paid/terminal states -> 409 INVALID_STATE_TRANSITION
    for (const st of ALL_ORDER_STATUSES) {
      if (st === 'DRAFT' || st === 'PENDING_PAYMENT') continue;
      await expectErrorEnvelope(
        await request.post(`/orders/${byStatus[st]}/apply-promo`, {
          headers: bearerHeaders(cust.accessToken),
          data: { code: 'HEMAT10' },
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
      await expectErrorEnvelope(
        await request.delete(`/orders/${byStatus[st]}/promo`, {
          headers: bearerHeaders(cust.accessToken),
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
    }
  });

  test('TC-ORD-038, TC-ORD-039 & TC-ORD-040: /status non-fulfillment targets (409) & unknown enum (422), CUSTOMER RBAC 403 on /status, and full immutability of 4 terminal states', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'ord038', 100_000);
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const byStatus = await seedOrdersAcrossStatuses(request, cust.email, [
      'DRAFT',
      'PENDING_PAYMENT',
      'PAID',
      'CANCELLED',
      'EXPIRED',
      'REFUNDED',
      'REFUND_REJECTED',
    ]);

    // TC-ORD-038: Non-fulfillment OrderStatus targets ("PAID", "CANCELLED", "EXPIRED") -> 409 INVALID_STATE_TRANSITION;
    // unknown non-enum string ("SHIPPED") -> 422 VALIDATION_ERROR
    for (const nonFulfillment of ['PAID', 'CANCELLED', 'EXPIRED']) {
      await expectErrorEnvelope(
        await request.post(`/orders/${byStatus.PAID}/status`, {
          headers: bearerHeaders(admin.access_token),
          data: { status: nonFulfillment },
        }),
        409,
        'INVALID_STATE_TRANSITION',
      );
    }
    await expectErrorEnvelope(
      await request.post(`/orders/${byStatus.PAID}/status`, {
        headers: bearerHeaders(admin.access_token),
        data: { status: 'SHIPPED' },
      }),
      422,
      'VALIDATION_ERROR',
    );

    // TC-ORD-039: CUSTOMER calling POST /orders/{id}/status gets 403 FORBIDDEN before state check
    for (const ordId of [byStatus.PAID, byStatus.DRAFT]) {
      await expectErrorEnvelope(
        await request.post(`/orders/${ordId}/status`, {
          headers: bearerHeaders(cust.accessToken),
          data: { status: 'PROCESSING' },
        }),
        403,
        'FORBIDDEN',
      );
    }

    // TC-ORD-040: Complete immutability of the 4 terminal states (CANCELLED, EXPIRED, REFUNDED, REFUND_REJECTED)
    const terminalStatuses: OrderStatusLiteral[] = [
      'CANCELLED',
      'EXPIRED',
      'REFUNDED',
      'REFUND_REJECTED',
    ];
    for (const termSt of terminalStatuses) {
      const ordId = byStatus[termSt];
      const before = await expectJsonSuccess<OrderDto>(
        await request.get(`/orders/${ordId}`, { headers: bearerHeaders(cust.accessToken) }),
        200,
      );

      await request.post(`/orders/${ordId}/submit`, { headers: bearerHeaders(cust.accessToken) });
      await request.post(`/orders/${ordId}/cancel`, { headers: bearerHeaders(cust.accessToken) });
      await request.post(`/orders/${ordId}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `term-${termSt}-${crypto.randomUUID()}`,
        }),
      });
      await request.post(`/orders/${ordId}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: 'HEMAT10' },
      });
      await request.post(`/orders/${ordId}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'Coba mutasi order terminal' },
      });
      await request.post(`/orders/${ordId}/status`, {
        headers: bearerHeaders(admin.access_token),
        data: { status: 'PROCESSING' },
      });

      const after = await expectJsonSuccess<OrderDto>(
        await request.get(`/orders/${ordId}`, { headers: bearerHeaders(cust.accessToken) }),
        200,
      );
      expect(after.status).toBe(termSt);
      expect(after.total).toBe(before.total);
      expect(after.discount).toBe(before.discount);
    }

    await assertInvariantsOk(request);
  });
});
