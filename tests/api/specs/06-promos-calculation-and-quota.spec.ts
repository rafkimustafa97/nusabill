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

interface PromoDto {
  id: string;
  code: string;
  discount_type: 'PERCENT' | 'FIXED';
  value: number;
  max_discount: number | null;
  min_spend: number;
  quota: number;
  used: number;
  valid_from: string;
  valid_to: string;
  active: boolean;
}

interface PromoListDto {
  items: PromoDto[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

interface OrderDto {
  id: string;
  user_id: string;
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

interface RefundDto {
  id: string;
  order_id: string;
  amount: number;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED';
}

interface AuditLogListDto {
  items: Array<{
    id: string;
    actor_id: string | null;
    action: string;
    entity_type: string;
    entity_id: string;
    before_payload: Record<string, unknown> | null;
    after_payload: Record<string, unknown> | null;
  }>;
  total: number;
}

interface ProductListDto {
  items: Array<{ id: string; sku: string; price: number }>;
}

function uniquePromoCode(prefix: string): string {
  return `TPRM-${prefix}-${crypto.randomUUID().slice(0, 6)}`.toUpperCase();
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

async function getSkuMap(
  ctx: APIRequestContext,
  accessToken: string,
  skus: string[],
): Promise<Record<string, { id: string; price: number }>> {
  const body = await expectJsonSuccess<ProductListDto>(
    await ctx.get('/products?page_size=100', { headers: bearerHeaders(accessToken) }),
    200,
  );
  const map: Record<string, { id: string; price: number }> = {};
  for (const sku of skus) {
    const found = body.items.find((p) => p.sku === sku);
    expect(found, `Expected SKU ${sku}`).toBeDefined();
    map[sku] = { id: found!.id, price: found!.price };
  }
  return map;
}

test.describe('Module 6 — Promo bps Arithmetic, Decision Table (BR-03), & Quota Races (Q12-D..Q14-D)', () => {
  // -------------------------------------------------------------------------
  // 6.1 bps Floor Discount Arithmetic, Zero-Total Lifecycle, & Admin Promo CRUD (Q12-D)
  // -------------------------------------------------------------------------

  test('TC-PRM-001 & TC-PRM-002: Non-divisible bps rounding vectors strictly use integer floor ((subtotal * value) // 10000), never ceil [Kills BUG_WRONG_ROUNDING]', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'prm001', 0);
    const skus = await getSkuMap(request, cust.accessToken, [
      'PULSA-REG-20K', // 21,500
      'PULSA-REG-5K', // 6,500
    ]);

    const c333 = uniquePromoCode('G333');
    const c1 = uniquePromoCode('BPS1');
    const c9999 = uniquePromoCode('BPS9999');

    await seedScenario(request, {
      promos: [
        { code: c333, discount_type: 'PERCENT', value: 333, min_spend: 0, quota: 20 },
        { code: c1, discount_type: 'PERCENT', value: 1, min_spend: 0, quota: 20 },
        { code: c9999, discount_type: 'PERCENT', value: 9_999, min_spend: 0, quota: 20 },
      ],
    });

    // TC-PRM-001: 21,500 * 333 / 10,000 = 715.95 -> MUST floor to 715 (NOT 716!)
    const o20k = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['PULSA-REG-20K']!.id, qty: 1 }] },
      }),
      201,
    );
    const applied95 = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${o20k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: c333 },
      }),
      200,
    );
    expect(applied95.subtotal).toBe(21_500);
    expect(applied95.discount).toBe(715);
    expect(applied95.total).toBe(20_785);

    // TC-PRM-002: Matrix on subtotal 6,500:
    // - 1 bps: 6,500 * 1 / 10,000 = 0.65 -> 0
    // - 333 bps: 6,500 * 333 / 10,000 = 216.45 -> 216
    // - 9999 bps: 6,500 * 9999 / 10,000 = 6,499.35 -> 6,499
    const o5k = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['PULSA-REG-5K']!.id, qty: 1 }] },
      }),
      201,
    );

    for (const [code, expectedDiscount] of [
      [c1, 0],
      [c333, 216],
      [c9999, 6_499],
    ] as const) {
      const updated = await expectJsonSuccess<OrderDto>(
        await request.post(`/orders/${o5k.id}/apply-promo`, {
          headers: bearerHeaders(cust.accessToken),
          data: { code },
        }),
        200,
      );
      expect(updated.discount).toBe(expectedDiscount);
      expect(updated.total).toBe(6_500 - expectedDiscount);
    }
  });

  test('TC-PRM-003 & TC-PRM-004: PERCENT max_discount cap (raw < cap, raw == cap, raw > cap) vs uncapped max_discount=null', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'prm003', 0);
    const skus = await getSkuMap(request, cust.accessToken, [
      'PULSA-REG-100K', // 100,000
      'PULSA-REG-50K', // 50,000
      'VOUCHER-BELANJA-500K', // 500,000
    ]);

    const cappedCode = uniquePromoCode('CAP25K');
    const uncappedCode = uniquePromoCode('NOCAP25');
    await seedScenario(request, {
      promos: [
        {
          code: cappedCode,
          discount_type: 'PERCENT',
          value: 1_000, // 10%
          max_discount: 25_000,
          min_spend: 20_000,
          quota: 20,
        },
        {
          code: uncappedCode,
          discount_type: 'PERCENT',
          value: 2_500, // 25%
          max_discount: null,
          min_spend: 0,
          quota: 20,
        },
      ],
    });

    // TC-PRM-003: raw < cap (100k -> 10k), raw == cap (250k -> 25k), raw > cap (500k -> raw 50k capped at 25k)
    for (const [items, expectedSubtotal, expectedDiscount] of [
      [[{ product_id: skus['PULSA-REG-100K']!.id, qty: 1 }], 100_000, 10_000],
      [[{ product_id: skus['PULSA-REG-50K']!.id, qty: 5 }], 250_000, 25_000],
      [[{ product_id: skus['VOUCHER-BELANJA-500K']!.id, qty: 1 }], 500_000, 25_000],
    ] as const) {
      const ord = await expectJsonSuccess<OrderDto>(
        await request.post('/orders', {
          headers: bearerHeaders(cust.accessToken),
          data: { items },
        }),
        201,
      );
      const res = await expectJsonSuccess<OrderDto>(
        await request.post(`/orders/${ord.id}/apply-promo`, {
          headers: bearerHeaders(cust.accessToken),
          data: { code: cappedCode },
        }),
        200,
      );
      expect(res.subtotal).toBe(expectedSubtotal);
      expect(res.discount).toBe(expectedDiscount);
      expect(res.total).toBe(expectedSubtotal - expectedDiscount);
    }

    // TC-PRM-004: max_discount == null on Rp1,000,000 -> full Rp250,000 discount
    const bigOrd = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['VOUCHER-BELANJA-500K']!.id, qty: 2 }] },
      }),
      201,
    );
    const uncappedRes = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${bigOrd.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: uncappedCode },
      }),
      200,
    );
    expect(uncappedRes.discount).toBe(250_000);
    expect(uncappedRes.total).toBe(750_000);
  });

  test('TC-PRM-005 & TC-PRM-006: FIXED discount clamping (value > subtotal -> total == 0) and complete Free-Order (orders.total == 0) lifecycle (IMP-09)', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'prm005', 0); // Rp0 balance!
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const skus = await getSkuMap(request, cust.accessToken, [
      'PULSA-REG-50K', // 50,000
      'DATA-HARIAN-1GB', // 8,000
    ]);

    const fixed15k = uniquePromoCode('FIX15K');
    const fixed100k = uniquePromoCode('FIX100K');
    const seededPromos = await seedScenario(request, {
      promos: [
        { code: fixed15k, discount_type: 'FIXED', value: 15_000, min_spend: 50_000, quota: 10 },
        { code: fixed100k, discount_type: 'FIXED', value: 100_000, min_spend: 0, quota: 10 },
      ],
    });
    const fixed100kId = seededPromos.promos.find((p) => p.code === fixed100k)!.id;

    // TC-PRM-005 (part 1): Normal FIXED value < subtotal (50k - 15k = 35k)
    const ord50k = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['PULSA-REG-50K']!.id, qty: 1 }] },
      }),
      201,
    );
    const applied50k = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${ord50k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: fixed15k },
      }),
      200,
    );
    expect(applied50k.discount).toBe(15_000);
    expect(applied50k.total).toBe(35_000);

    // TC-PRM-005 (part 2): Clamping FIXED value (100k) > subtotal (8k) -> discount=8,000, total=0
    const freeOrd = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['DATA-HARIAN-1GB']!.id, qty: 1 }] },
      }),
      201,
    );
    const clamped = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${freeOrd.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: fixed100k },
      }),
      200,
    );
    expect(clamped.discount).toBe(8_000);
    expect(clamped.total).toBe(0);

    // TC-PRM-006: Pay Rp0 order with Rp0 wallet balance -> PAID, attempt_id=null, 0 ledger entries, promo.used += 1, HTML invoice 200, refund rejected 422
    const freePay = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${freeOrd.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, {
          'Idempotency-Key': `free-order-${freeOrd.id}`,
        }),
      }),
      200,
    );
    expect(freePay.order.status).toBe('PAID');
    expect(freePay.attempt_id).toBeNull();
    expect(freePay.amount).toBe(0);
    expect(freePay.wallet_balance).toBe(0);

    const ledger = await expectJsonSuccess<{ total: number }>(
      await request.get('/me/ledger', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(ledger.total).toBe(0);

    const promoAfter = await expectJsonSuccess<PromoDto>(
      await request.get(`/admin/promos/${fixed100kId}`, {
        headers: bearerHeaders(admin.access_token),
      }),
      200,
    );
    expect(promoAfter.used).toBe(1);

    const invRes = await request.get(`/orders/${freeOrd.id}/invoice`, {
      headers: bearerHeaders(cust.accessToken),
    });
    expect(invRes.status()).toBe(200);
    expect(await invRes.text()).toContain('NB-');

    const refundZeroRes = await request.post(`/orders/${freeOrd.id}/refund`, {
      headers: bearerHeaders(cust.accessToken),
      data: { reason: 'Coba refund order gratis Rp0' },
    });
    await expectErrorEnvelope(refundZeroRes, 422, 'VALIDATION_ERROR');
  });

  test('TC-PRM-007: Apply, replace with 2nd promo, and DELETE /promo work on both DRAFT and PENDING_PAYMENT without consuming promos.used', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'prm007', 0);
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const skus = await getSkuMap(request, cust.accessToken, ['PULSA-REG-100K']);

    const p1Code = uniquePromoCode('REP10');
    const p2Code = uniquePromoCode('REP15K');
    const seeded = await seedScenario(request, {
      promos: [
        { code: p1Code, discount_type: 'PERCENT', value: 1_000, min_spend: 0, quota: 10 },
        { code: p2Code, discount_type: 'FIXED', value: 15_000, min_spend: 0, quota: 10 },
      ],
    });

    for (const asDraft of [true, false]) {
      const ord = await expectJsonSuccess<OrderDto>(
        await request.post('/orders', {
          headers: bearerHeaders(cust.accessToken),
          data: {
            items: [{ product_id: skus['PULSA-REG-100K']!.id, qty: 1 }],
            as_draft: asDraft,
          },
        }),
        201,
      );

      const step1 = await expectJsonSuccess<OrderDto>(
        await request.post(`/orders/${ord.id}/apply-promo`, {
          headers: bearerHeaders(cust.accessToken),
          data: { code: p1Code },
        }),
        200,
      );
      expect(step1.discount).toBe(10_000);
      expect(step1.total).toBe(90_000);

      // Replace directly with p2Code
      const step2 = await expectJsonSuccess<OrderDto>(
        await request.post(`/orders/${ord.id}/apply-promo`, {
          headers: bearerHeaders(cust.accessToken),
          data: { code: p2Code },
        }),
        200,
      );
      expect(step2.discount).toBe(15_000);
      expect(step2.total).toBe(85_000);

      // Detach promo
      const step3 = await expectJsonSuccess<OrderDto>(
        await request.delete(`/orders/${ord.id}/promo`, {
          headers: bearerHeaders(cust.accessToken),
        }),
        200,
      );
      expect(step3.promo_id).toBeNull();
      expect(step3.discount).toBe(0);
      expect(step3.total).toBe(100_000);
    }

    for (const p of seeded.promos) {
      const dto = await expectJsonSuccess<PromoDto>(
        await request.get(`/admin/promos/${p.id}`, {
          headers: bearerHeaders(admin.access_token),
        }),
        200,
      );
      expect(dto.used).toBe(0);
    }
  });

  test('TC-PRM-008..014 & TC-PRM-038: Admin Promo CRUD schema BVA (1..10000 bps, FIXED max_discount, valid_to > valid_from, quota >= used, duplicate code 409, filters, soft-delete, audit logs, and quota=0 behavior)', async ({
    request,
  }) => {
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const cust = await createIsolatedCustomer(request, 'prm008', 0);
    const skus = await getSkuMap(request, cust.accessToken, ['PULSA-REG-50K']);

    const validFrom = '2025-01-01T00:00:00Z';
    const validTo = '2030-12-31T23:59:59Z';
    const createdIdsToCleanup: string[] = [];

    try {
      // TC-PRM-008: PERCENT bps BVA: 0 & 10001 -> 422; 1 & 10000 -> 201
      for (const badBps of [0, 10_001]) {
        await expectErrorEnvelope(
          await request.post('/admin/promos', {
            headers: bearerHeaders(admin.access_token),
            data: {
              code: uniquePromoCode('BADBPS'),
              discount_type: 'PERCENT',
              value: badBps,
              quota: 10,
              valid_from: validFrom,
              valid_to: validTo,
            },
          }),
          422,
          'VALIDATION_ERROR',
        );
      }
      for (const goodBps of [1, 10_000]) {
        const created = await expectJsonSuccess<PromoDto>(
          await request.post('/admin/promos', {
            headers: bearerHeaders(admin.access_token),
            data: {
              code: uniquePromoCode(`OK${goodBps}`),
              discount_type: 'PERCENT',
              value: goodBps,
              quota: 10,
              valid_from: validFrom,
              valid_to: validTo,
            },
          }),
          201,
        );
        createdIdsToCleanup.push(created.id);
      }

      // TC-PRM-009: FIXED with value <= 0 or non-null max_discount -> 422 VALIDATION_ERROR
      await expectErrorEnvelope(
        await request.post('/admin/promos', {
          headers: bearerHeaders(admin.access_token),
          data: {
            code: uniquePromoCode('FIX0'),
            discount_type: 'FIXED',
            value: 0,
            quota: 10,
            valid_from: validFrom,
            valid_to: validTo,
          },
        }),
        422,
        'VALIDATION_ERROR',
      );
      await expectErrorEnvelope(
        await request.post('/admin/promos', {
          headers: bearerHeaders(admin.access_token),
          data: {
            code: uniquePromoCode('FIXMAX'),
            discount_type: 'FIXED',
            value: 10_000,
            max_discount: 10_000,
            quota: 10,
            valid_from: validFrom,
            valid_to: validTo,
          },
        }),
        422,
        'VALIDATION_ERROR',
      );

      // TC-PRM-010: valid_to == valid_from & valid_to < valid_from -> 422 VALIDATION_ERROR
      for (const badTo of [validFrom, '2024-12-31T23:59:59Z']) {
        await expectErrorEnvelope(
          await request.post('/admin/promos', {
            headers: bearerHeaders(admin.access_token),
            data: {
              code: uniquePromoCode('BADDATE'),
              discount_type: 'PERCENT',
              value: 500,
              quota: 10,
              valid_from: validFrom,
              valid_to: badTo,
            },
          }),
          422,
          'VALIDATION_ERROR',
        );
      }

      // TC-PRM-011: PUT quota < used (422) vs quota == used (200)
      const used3Code = uniquePromoCode('USED3');
      const seededUsed3 = await seedScenario(request, {
        promos: [
          {
            code: used3Code,
            discount_type: 'FIXED',
            value: 5_000,
            quota: 10,
            used: 3,
          },
        ],
      });
      const used3Id = seededUsed3.promos[0]!.id;
      createdIdsToCleanup.push(used3Id);

      await expectErrorEnvelope(
        await request.put(`/admin/promos/${used3Id}`, {
          headers: bearerHeaders(admin.access_token),
          data: {
            code: used3Code,
            discount_type: 'FIXED',
            value: 5_000,
            quota: 2,
            valid_from: validFrom,
            valid_to: validTo,
            active: true,
          },
        }),
        422,
        'VALIDATION_ERROR',
      );
      const exactQuota = await expectJsonSuccess<PromoDto>(
        await request.put(`/admin/promos/${used3Id}`, {
          headers: bearerHeaders(admin.access_token),
          data: {
            code: used3Code,
            discount_type: 'FIXED',
            value: 5_000,
            quota: 3,
            valid_from: validFrom,
            valid_to: validTo,
            active: true,
          },
        }),
        200,
      );
      expect(exactQuota.quota).toBe(3);

      // TC-PRM-012: Case-insensitive duplicate code (409 CONFLICT) & invalid pattern/1-char (422)
      await expectErrorEnvelope(
        await request.post('/admin/promos', {
          headers: bearerHeaders(admin.access_token),
          data: {
            code: 'hemat10',
            discount_type: 'PERCENT',
            value: 500,
            quota: 10,
            valid_from: validFrom,
            valid_to: validTo,
          },
        }),
        409,
        'CONFLICT',
      );
      for (const badCode of ['A', 'BAD CODE SPACE']) {
        await expectErrorEnvelope(
          await request.post('/admin/promos', {
            headers: bearerHeaders(admin.access_token),
            data: {
              code: badCode,
              discount_type: 'PERCENT',
              value: 500,
              quota: 10,
              valid_from: validFrom,
              valid_to: validTo,
            },
          }),
          422,
          'VALIDATION_ERROR',
        );
      }

      // TC-PRM-014 & TC-PRM-038: Create promo with quota=0 -> rejects apply-promo (422 PROMO_QUOTA_EXHAUSTED),
      // then update & soft-delete -> verify PROMO_CREATE, PROMO_UPDATE, PROMO_DELETE in audit_logs
      const q0Code = uniquePromoCode('ZEROQ');
      const createdQ0 = await expectJsonSuccess<PromoDto>(
        await request.post('/admin/promos', {
          headers: bearerHeaders(admin.access_token),
          data: {
            code: q0Code,
            discount_type: 'PERCENT',
            value: 1_000,
            quota: 0,
            valid_from: validFrom,
            valid_to: validTo,
          },
        }),
        201,
      );

      // TC-PRM-038: quota=0 immediately rejects apply-promo with 422 PROMO_QUOTA_EXHAUSTED
      const ordForQ0 = await expectJsonSuccess<OrderDto>(
        await request.post('/orders', {
          headers: bearerHeaders(cust.accessToken),
          data: { items: [{ product_id: skus['PULSA-REG-50K']!.id, qty: 1 }] },
        }),
        201,
      );
      await expectErrorEnvelope(
        await request.post(`/orders/${ordForQ0.id}/apply-promo`, {
          headers: bearerHeaders(cust.accessToken),
          data: { code: q0Code },
        }),
        422,
        'PROMO_QUOTA_EXHAUSTED',
      );

      // Update & Soft-Delete createdQ0
      await expectJsonSuccess<PromoDto>(
        await request.put(`/admin/promos/${createdQ0.id}`, {
          headers: bearerHeaders(admin.access_token),
          data: {
            code: q0Code,
            discount_type: 'PERCENT',
            value: 1_500,
            quota: 5,
            valid_from: validFrom,
            valid_to: validTo,
            active: true,
          },
        }),
        200,
      );
      const deletedQ0 = await expectJsonSuccess<PromoDto>(
        await request.delete(`/admin/promos/${createdQ0.id}`, {
          headers: bearerHeaders(admin.access_token),
        }),
        200,
      );
      expect(deletedQ0.active).toBe(false);

      // TC-PRM-013: Admin list filters (q, active=false) & 404 on unknown UUID
      const inactiveList = await expectJsonSuccess<PromoListDto>(
        await request.get(`/admin/promos?active=false&q=${encodeURIComponent(q0Code)}`, {
          headers: bearerHeaders(admin.access_token),
        }),
        200,
      );
      expect(inactiveList.total).toBe(1);
      expect(inactiveList.items[0]!.id).toBe(createdQ0.id);

      await expectErrorEnvelope(
        await request.get(`/admin/promos/${crypto.randomUUID()}`, {
          headers: bearerHeaders(admin.access_token),
        }),
        404,
        'NOT_FOUND',
      );

      // TC-PRM-014: Audit log records PROMO_CREATE, PROMO_UPDATE, PROMO_DELETE with snapshots
      const audits = await expectJsonSuccess<AuditLogListDto>(
        await request.get(
          `/admin/audit-logs?entity_type=PROMO&entity_id=${createdQ0.id}&page_size=20`,
          { headers: bearerHeaders(admin.access_token) },
        ),
        200,
      );
      const actions = audits.items.map((a) => a.action);
      expect(actions).toContain('PROMO_CREATE');
      expect(actions).toContain('PROMO_UPDATE');
      expect(actions).toContain('PROMO_DELETE');

      const createLog = audits.items.find((a) => a.action === 'PROMO_CREATE')!;
      expect(createLog.before_payload).toBeNull();
      expect(createLog.after_payload?.['code']).toBe(q0Code);

      const deleteLog = audits.items.find((a) => a.action === 'PROMO_DELETE')!;
      expect(deleteLog.before_payload?.['active']).toBe(true);
      expect(deleteLog.after_payload?.['active']).toBe(false);
    } finally {
      for (const pid of createdIdsToCleanup) {
        await request.delete(`/admin/promos/${pid}`, {
          headers: bearerHeaders(admin.access_token),
        });
      }
    }
  });

  // -------------------------------------------------------------------------
  // 6.2 Eligibility Decision Table (BR-03), Multi-Fault Priority & Mid-Flight Re-validation (Q13-D)
  // -------------------------------------------------------------------------

  test('TC-PRM-015..019, TC-PRM-022 & TC-PRM-029: Decision Table Rules R1..R7, exact Rp1 min_spend BVA, case/whitespace normalization, and blank code 422 [Kills BUG_PROMO_EXPIRED_OK]', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'prm015', 0);
    const skus = await getSkuMap(request, cust.accessToken, [
      'PULSA-REG-50K', // 50,000
      'VOUCHER-MUSIK-30D', // 49,000
    ]);

    const inactiveCode = uniquePromoCode('NONAKTIF');
    const min50000Code = uniquePromoCode('MIN50000');
    const min50001Code = uniquePromoCode('MIN50001'); // exact subtotal + Rp1 against PULSA-REG-50K!
    await seedScenario(request, {
      promos: [
        { code: inactiveCode, discount_type: 'FIXED', value: 5_000, active: false, quota: 10 },
        { code: min50000Code, discount_type: 'FIXED', value: 5_000, min_spend: 50_000, quota: 10 },
        { code: min50001Code, discount_type: 'FIXED', value: 5_000, min_spend: 50_001, quota: 10 },
      ],
    });

    const ord50k = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['PULSA-REG-50K']!.id, qty: 1 }] },
      }),
      201,
    );

    // TC-PRM-015 (Rule R1): Non-existent promo code -> 404 NOT_FOUND
    await expectErrorEnvelope(
      await request.post(`/orders/${ord50k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: 'GHOSTMARKET99' },
      }),
      404,
      'NOT_FOUND',
    );

    // TC-PRM-016 (Rule R2): Inactive promo code -> 404 NOT_FOUND
    await expectErrorEnvelope(
      await request.post(`/orders/${ord50k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: inactiveCode },
      }),
      404,
      'NOT_FOUND',
    );

    // TC-PRM-017 (Rule R4 — Primary killer of BUG_PROMO_EXPIRED_OK): Seeded EXPIRED20 -> 422 PROMO_EXPIRED
    await expectErrorEnvelope(
      await request.post(`/orders/${ord50k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: 'EXPIRED20' },
      }),
      422,
      'PROMO_EXPIRED',
    );
    const unchangedAfterExpired = await expectJsonSuccess<OrderDto>(
      await request.get(`/orders/${ord50k.id}`, { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(unchangedAfterExpired.discount).toBe(0);

    // TC-PRM-018 (Rule R5): Seeded HABIS50 (10/10) -> 422 PROMO_QUOTA_EXHAUSTED
    await expectErrorEnvelope(
      await request.post(`/orders/${ord50k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: 'HABIS50' },
      }),
      422,
      'PROMO_QUOTA_EXHAUSTED',
    );

    // TC-PRM-019 (Rule R6 + 3-point min_spend BVA):
    // 1) Order Rp49,000 vs min_spend Rp50,000 -> 422 PROMO_MIN_SPEND
    const ord49k = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['VOUCHER-MUSIK-30D']!.id, qty: 1 }] },
      }),
      201,
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${ord49k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: min50000Code },
      }),
      422,
      'PROMO_MIN_SPEND',
    );
    // 2) Exact Rp1 deficit: Order Rp50,000 vs min_spend Rp50,001 (subtotal == min_spend - 1) -> 422 PROMO_MIN_SPEND
    await expectErrorEnvelope(
      await request.post(`/orders/${ord50k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: min50001Code },
      }),
      422,
      'PROMO_MIN_SPEND',
    );
    // 3) Exact boundary: Order Rp50,000 vs min_spend Rp50,000 (subtotal == min_spend) -> 200 OK
    const exactMin = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${ord50k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: min50000Code },
      }),
      200,
    );
    expect(exactMin.discount).toBe(5_000);

    // TC-PRM-022: Case-insensitive + surrounding whitespace normalization
    const normApplied = await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${ord50k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: '  hemat10  ' },
      }),
      200,
    );
    expect(normApplied.discount).toBe(5_000);

    // TC-PRM-029: Empty or whitespace-only code -> 422 VALIDATION_ERROR
    for (const blank of ['', '   ']) {
      await expectErrorEnvelope(
        await request.post(`/orders/${ord50k.id}/apply-promo`, {
          headers: bearerHeaders(cust.accessToken),
          data: { code: blank },
        }),
        422,
        'VALIDATION_ERROR',
      );
    }
  });

  test('TC-PRM-024..028: Mid-flight promo invalidation before /pay (deactivated -> 404, min_spend raised -> 422) and strict multi-fault priority order (404 > PROMO_EXPIRED > PROMO_QUOTA_EXHAUSTED > PROMO_MIN_SPEND)', async ({
    request,
  }) => {
    const cust = await createIsolatedCustomer(request, 'prm024', 200_000);
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const skus = await getSkuMap(request, cust.accessToken, [
      'PULSA-REG-50K', // 50,000
      'DATA-HARIAN-1GB', // 8,000
    ]);

    const deactCode = uniquePromoCode('MIDDEL');
    const hikeCode = uniquePromoCode('MIDMIN');
    const pInactiveAndExpired = uniquePromoCode('PRIO1');
    const pExpiredExhaustedMin = uniquePromoCode('PRIO2');
    const pExhaustedAndMin = uniquePromoCode('PRIO3');

    const seeded = await seedScenario(request, {
      promos: [
        { code: deactCode, discount_type: 'FIXED', value: 5_000, min_spend: 10_000, quota: 10 },
        { code: hikeCode, discount_type: 'FIXED', value: 5_000, min_spend: 50_000, quota: 10 },
        {
          code: pInactiveAndExpired,
          discount_type: 'FIXED',
          value: 5_000,
          active: false,
          valid_from: '2020-01-01T00:00:00Z',
          valid_to: '2020-02-01T00:00:00Z',
          quota: 5,
          used: 5,
          min_spend: 999_999,
        },
        {
          code: pExpiredExhaustedMin,
          discount_type: 'FIXED',
          value: 5_000,
          active: true,
          valid_from: '2020-01-01T00:00:00Z',
          valid_to: '2020-02-01T00:00:00Z',
          quota: 5,
          used: 5,
          min_spend: 999_999,
        },
        {
          code: pExhaustedAndMin,
          discount_type: 'FIXED',
          value: 5_000,
          active: true,
          quota: 5,
          used: 5,
          min_spend: 999_999,
        },
      ],
    });
    const deactPromoId = seeded.promos.find((p) => p.code === deactCode)!.id;
    const hikePromoId = seeded.promos.find((p) => p.code === hikeCode)!.id;

    // TC-PRM-024: Apply promo -> Admin soft-deletes promo -> /pay rejects 404 NOT_FOUND without debiting wallet
    const oDeact = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['PULSA-REG-50K']!.id, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oDeact.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: deactCode },
      }),
      200,
    );
    await expectJsonSuccess<PromoDto>(
      await request.delete(`/admin/promos/${deactPromoId}`, {
        headers: bearerHeaders(admin.access_token),
      }),
      200,
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${oDeact.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `prm024-${oDeact.id}` }),
      }),
      404,
      'NOT_FOUND',
    );

    // TC-PRM-025: Apply promo -> Admin raises min_spend to 100,000 -> /pay rejects 422 PROMO_MIN_SPEND without debiting wallet
    const oHike = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['PULSA-REG-50K']!.id, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oHike.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: hikeCode },
      }),
      200,
    );
    await expectJsonSuccess<PromoDto>(
      await request.put(`/admin/promos/${hikePromoId}`, {
        headers: bearerHeaders(admin.access_token),
        data: {
          code: hikeCode,
          discount_type: 'FIXED',
          value: 5_000,
          min_spend: 100_000,
          quota: 10,
          valid_from: '2025-01-01T00:00:00Z',
          valid_to: '2030-12-31T23:59:59Z',
          active: true,
        },
      }),
      200,
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${oHike.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `prm025-${oHike.id}` }),
      }),
      422,
      'PROMO_MIN_SPEND',
    );

    const wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust.accessToken) }),
      200,
    );
    expect(wallet.balance).toBe(200_000);

    // TC-PRM-026, TC-PRM-027, TC-PRM-028: Multi-Condition Priority Proof on Rp8,000 order
    const ord8k = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['DATA-HARIAN-1GB']!.id, qty: 1 }] },
      }),
      201,
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${ord8k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: pInactiveAndExpired },
      }),
      404,
      'NOT_FOUND',
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${ord8k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: pExpiredExhaustedMin },
      }),
      422,
      'PROMO_EXPIRED',
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${ord8k.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: pExhaustedAndMin },
      }),
      422,
      'PROMO_QUOTA_EXHAUSTED',
    );
  });

  // -------------------------------------------------------------------------
  // 6.3 Promo Quota Lifecycle, Refund Restoration (IMP-10), & Parallel Quota Race (Q14-D)
  // -------------------------------------------------------------------------

  test('TC-PRM-030, TC-PRM-031, TC-PRM-032 & TC-PRM-033: Quota is NOT consumed on apply/submit/cancel, blocks 2nd pre-applied order at /pay, restores used -= 1 on refund APPROVED, and does NOT restore on refund REJECTED', async ({
    request,
  }) => {
    const cust1 = await createIsolatedCustomer(request, 'prm030a', 200_000);
    const cust2 = await createIsolatedCustomer(request, 'prm030b', 200_000);
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const skus = await getSkuMap(request, cust1.accessToken, ['PULSA-REG-50K']);
    const pid = skus['PULSA-REG-50K']!.id;

    const kuota1Code = uniquePromoCode('KUOTA1');
    const seeded = await seedScenario(request, {
      promos: [{ code: kuota1Code, discount_type: 'FIXED', value: 10_000, quota: 1, used: 0 }],
    });
    const kuota1Id = seeded.promos[0]!.id;

    // TC-PRM-030: Apply on DRAFT -> submit -> cancel -> used remains 0
    const draft = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust1.accessToken),
        data: { items: [{ product_id: pid, qty: 1 }], as_draft: true },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${draft.id}/apply-promo`, {
        headers: bearerHeaders(cust1.accessToken),
        data: { code: kuota1Code },
      }),
      200,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${draft.id}/submit`, {
        headers: bearerHeaders(cust1.accessToken),
      }),
      200,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${draft.id}/cancel`, {
        headers: bearerHeaders(cust1.accessToken),
      }),
      200,
    );
    expect(
      (
        await expectJsonSuccess<PromoDto>(
          await request.get(`/admin/promos/${kuota1Id}`, {
            headers: bearerHeaders(admin.access_token),
          }),
          200,
        )
      ).used,
    ).toBe(0);

    // TC-PRM-031: Both O1 (cust1) and O2 (cust2) pre-apply KUOTA1 while used == 0
    const o1 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust1.accessToken),
        data: { items: [{ product_id: pid, qty: 1 }] },
      }),
      201,
    );
    const o2 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust2.accessToken),
        data: { items: [{ product_id: pid, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${o1.id}/apply-promo`, {
        headers: bearerHeaders(cust1.accessToken),
        data: { code: kuota1Code },
      }),
      200,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${o2.id}/apply-promo`, {
        headers: bearerHeaders(cust2.accessToken),
        data: { code: kuota1Code },
      }),
      200,
    );

    // O1 pays first -> 200 PAID (used becomes 1/1)
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${o1.id}/pay`, {
        headers: bearerHeaders(cust1.accessToken, { 'Idempotency-Key': `prm031-o1-${o1.id}` }),
      }),
      200,
    );

    // O2 attempts to pay -> 422 PROMO_QUOTA_EXHAUSTED, cust2 wallet untouched at 200,000
    await expectErrorEnvelope(
      await request.post(`/orders/${o2.id}/pay`, {
        headers: bearerHeaders(cust2.accessToken, { 'Idempotency-Key': `prm031-o2a-${o2.id}` }),
      }),
      422,
      'PROMO_QUOTA_EXHAUSTED',
    );
    expect(
      (
        await expectJsonSuccess<{ balance: number }>(
          await request.get('/me/wallet', { headers: bearerHeaders(cust2.accessToken) }),
          200,
        )
      ).balance,
    ).toBe(200_000);

    // TC-PRM-032: O1 requests refund -> CS APPROVES -> KUOTA1.used drops back to 0 -> O2 now pays and SUCCEEDS!
    const ref1 = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${o1.id}/refund`, {
        headers: bearerHeaders(cust1.accessToken),
        data: { reason: 'Uji pengembalian kuota promo saat approve refund' },
      }),
      201,
    );
    await expectJsonSuccess<RefundDto>(
      await request.post(`/refunds/${ref1.id}/approve`, {
        headers: bearerHeaders(cs.access_token),
        data: { reason: 'Approve untuk melepas kuota' },
      }),
      200,
    );
    expect(
      (
        await expectJsonSuccess<PromoDto>(
          await request.get(`/admin/promos/${kuota1Id}`, {
            headers: bearerHeaders(admin.access_token),
          }),
          200,
        )
      ).used,
    ).toBe(0);

    const o2Paid = await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${o2.id}/pay`, {
        headers: bearerHeaders(cust2.accessToken, { 'Idempotency-Key': `prm032-o2b-${o2.id}` }),
      }),
      200,
    );
    expect(o2Paid.order.status).toBe('PAID');
    expect(o2Paid.wallet_balance).toBe(160_000); // 200,000 - (50,000 - 10,000)

    // TC-PRM-033: O2 requests refund -> CS REJECTS -> KUOTA1.used stays 1 (not restored!)
    const ref2 = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${o2.id}/refund`, {
        headers: bearerHeaders(cust2.accessToken),
        data: { reason: 'Uji reject refund tidak mengembalikan kuota promo' },
      }),
      201,
    );
    await expectJsonSuccess<RefundDto>(
      await request.post(`/refunds/${ref2.id}/reject`, {
        headers: bearerHeaders(cs.access_token),
        data: { reason: 'Ditolak karena tidak memenuhi syarat' },
      }),
      200,
    );
    expect(
      (
        await expectJsonSuccess<PromoDto>(
          await request.get(`/admin/promos/${kuota1Id}`, {
            headers: bearerHeaders(admin.access_token),
          }),
          200,
        )
      ).used,
    ).toBe(1);
  });

  test('TC-PRM-035: 5-Way Parallel Promo Quota Race — 5 funded orders simultaneously compete for quota=2 -> exact 2x 200 PAID + 3x 422 PROMO_QUOTA_EXHAUSTED with untouched loser wallets', async ({
    request,
  }) => {
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const flash2Code = uniquePromoCode('FLASH2');
    const seededPromo = await seedScenario(request, {
      promos: [{ code: flash2Code, discount_type: 'FIXED', value: 10_000, quota: 2, used: 0 }],
    });
    const flash2Id = seededPromo.promos[0]!.id;

    const racers = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        createIsolatedCustomer(request, `prm035u${idx}`, 100_000),
      ),
    );
    const skus = await getSkuMap(request, racers[0]!.accessToken, ['PULSA-REG-50K']);
    const pid = skus['PULSA-REG-50K']!.id;

    // All 5 racers create an order and pre-apply FLASH2 while used == 0
    const orders = await Promise.all(
      racers.map(async (r) => {
        const ord = await expectJsonSuccess<OrderDto>(
          await request.post('/orders', {
            headers: bearerHeaders(r.accessToken),
            data: { items: [{ product_id: pid, qty: 1 }] },
          }),
          201,
        );
        return expectJsonSuccess<OrderDto>(
          await request.post(`/orders/${ord.id}/apply-promo`, {
            headers: bearerHeaders(r.accessToken),
            data: { code: flash2Code },
          }),
          200,
        );
      }),
    );

    // Fire all 5 POST /orders/{id}/pay calls concurrently
    const payResponses = await Promise.all(
      orders.map((ord, idx) =>
        request.post(`/orders/${ord.id}/pay`, {
          headers: bearerHeaders(racers[idx]!.accessToken, {
            'Idempotency-Key': `flash2-race-${idx}-${ord.id}`,
          }),
        }),
      ),
    );

    const statuses = payResponses.map((r) => r.status());
    expect(statuses.filter((s) => s >= 500)).toHaveLength(0);
    expect(statuses.filter((s) => s === 200)).toHaveLength(2);
    expect(statuses.filter((s) => s === 422)).toHaveLength(3);

    for (let idx = 0; idx < 5; idx += 1) {
      const res = payResponses[idx]!;
      const wallet = await expectJsonSuccess<{ balance: number }>(
        await request.get('/me/wallet', {
          headers: bearerHeaders(racers[idx]!.accessToken),
        }),
        200,
      );
      if (res.status() === 200) {
        expect(wallet.balance).toBe(60_000); // 100k - (50k - 10k)
      } else {
        await expectErrorEnvelope(res, 422, 'PROMO_QUOTA_EXHAUSTED');
        expect(wallet.balance).toBe(100_000); // loser wallet untouched!
      }
    }

    const promoState = await expectJsonSuccess<PromoDto>(
      await request.get(`/admin/promos/${flash2Id}`, {
        headers: bearerHeaders(admin.access_token),
      }),
      200,
    );
    expect(promoState.used).toBe(2);

    await assertInvariantsOk(request);
  });
});
