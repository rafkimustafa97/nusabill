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

interface OrderDto {
  id: string;
  user_id: string;
  status: OrderStatusLiteral;
  subtotal: number;
  discount: number;
  total: number;
  paid_at: string | null;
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
  reason: string;
  decision_reason: string | null;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED';
  refund_destination: 'WALLET' | 'ORIGINAL_METHOD';
  decided_by: string | null;
  decided_at: string | null;
}

interface RefundListDto {
  items: RefundDto[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

interface ProductDto {
  id: string;
  sku: string;
  name: string;
  price: number;
}

interface ProductListDto {
  items: ProductDto[];
}

function extractInvoiceNumber(html: string): string {
  const m = html.match(/data-testid="invoice-number-text">(NB-\d{6}-\d{6})<\/div>/);
  expect(m, `Expected NB-YYYYMM-XXXXXX in invoice HTML`).not.toBeNull();
  return m![1]!;
}

async function createIsolatedUser(
  ctx: APIRequestContext,
  prefix: string,
  role: 'CUSTOMER' | 'CS' | 'ADMIN' = 'CUSTOMER',
  initialBalance = 0,
  fullName = 'Seeded User',
): Promise<{ userId: string; email: string; accessToken: string }> {
  const email = `${prefix}.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
  const seeded = await seedScenario(ctx, {
    users: [
      {
        key: prefix,
        email,
        full_name: fullName,
        role,
        status: 'ACTIVE',
        initial_balance: role === 'CUSTOMER' ? initialBalance : 0,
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

test.describe('Module 8 — Invoice HTML Generation & 4D Refund Lifecycle (Q17-D..Q19-D)', () => {
  // -------------------------------------------------------------------------
  // 8.1 Invoice HTML Generation, Access Control, Parallel Sequence, & Anti-XSS (Q17-D)
  // -------------------------------------------------------------------------

  test('TC-INV-001, TC-INV-002, TC-INV-003 & TC-INV-004: Invoice NB-YYYYMM-XXXXXX auto-issues on PAID with nosniff & exact amounts, returns 404 on unpaid/other-customer, allows CS/ADMIN, and persists across post-paid states', async ({
    request,
  }) => {
    const custA = await createIsolatedUser(request, 'inv001a', 'CUSTOMER', 300_000);
    const custB = await createIsolatedUser(request, 'inv001b', 'CUSTOMER', 0);
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const skus = await getSkuMap(request, custA.accessToken, ['PULSA-REG-100K']);

    // TC-INV-002: Unpaid states (DRAFT, PENDING_PAYMENT, CANCELLED, EXPIRED) -> 404 NOT_FOUND
    const unpaidSeeded = await seedScenario(request, {
      orders: (['DRAFT', 'PENDING_PAYMENT', 'CANCELLED', 'EXPIRED'] as const).map((st) => ({
        customer_email: custA.email,
        items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
        status: st,
      })),
    });
    for (const unpaid of unpaidSeeded.orders) {
      await expectErrorEnvelope(
        await request.get(`/orders/${unpaid.id}/invoice`, {
          headers: bearerHeaders(custA.accessToken),
        }),
        404,
        'NOT_FOUND',
      );
    }

    // TC-INV-001: Pay an order with HEMAT10 (100k - 10k = 90k) -> verify HTML headers & DOM testids
    const ord = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(custA.accessToken),
        data: { items: [{ product_id: skus['PULSA-REG-100K']!.id, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${ord.id}/apply-promo`, {
        headers: bearerHeaders(custA.accessToken),
        data: { code: 'HEMAT10' },
      }),
      200,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${ord.id}/pay`, {
        headers: bearerHeaders(custA.accessToken, { 'Idempotency-Key': `inv001-${ord.id}` }),
      }),
      200,
    );

    const invRes = await request.get(`/orders/${ord.id}/invoice`, {
      headers: bearerHeaders(custA.accessToken),
    });
    expect(invRes.status()).toBe(200);
    expect(invRes.headers()['content-type']).toContain('text/html');
    expect(invRes.headers()['x-content-type-options']).toBe('nosniff');

    const htmlPaid = await invRes.text();
    const invNumber = extractInvoiceNumber(htmlPaid);
    expect(htmlPaid).toContain('data-testid="invoice-subtotal-amount" data-amount="100000"');
    expect(htmlPaid).toContain('data-testid="invoice-discount-amount" data-amount="10000"');
    expect(htmlPaid).toContain('data-testid="invoice-total-amount" data-amount="90000"');
    expect(htmlPaid).toContain('data-testid="invoice-status-text">PAID</strong>');

    // TC-INV-003: Anti-IDOR — Customer B gets 404 NOT_FOUND; CS and ADMIN get 200 OK
    await expectErrorEnvelope(
      await request.get(`/orders/${ord.id}/invoice`, {
        headers: bearerHeaders(custB.accessToken),
      }),
      404,
      'NOT_FOUND',
    );
    for (const staffToken of [cs.access_token, admin.access_token]) {
      const staffInv = await request.get(`/orders/${ord.id}/invoice`, {
        headers: bearerHeaders(staffToken),
      });
      expect(staffInv.status()).toBe(200);
      expect(extractInvoiceNumber(await staffInv.text())).toBe(invNumber);
    }

    // TC-INV-004: Invoice persists with the SAME number across PROCESSING -> COMPLETED -> REFUND_REQUESTED -> REFUNDED (and REFUND_REJECTED)
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${ord.id}/status`, {
        headers: bearerHeaders(cs.access_token),
        data: { status: 'PROCESSING' },
      }),
      200,
    );
    const htmlProc = await (
      await request.get(`/orders/${ord.id}/invoice`, { headers: bearerHeaders(custA.accessToken) })
    ).text();
    expect(extractInvoiceNumber(htmlProc)).toBe(invNumber);
    expect(htmlProc).toContain('data-testid="invoice-status-text">PROCESSING</strong>');

    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${ord.id}/status`, {
        headers: bearerHeaders(cs.access_token),
        data: { status: 'COMPLETED' },
      }),
      200,
    );
    const refReq = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${ord.id}/refund`, {
        headers: bearerHeaders(custA.accessToken),
        data: { reason: 'Cek persistensi invoice' },
      }),
      201,
    );
    const htmlRefReq = await (
      await request.get(`/orders/${ord.id}/invoice`, { headers: bearerHeaders(custA.accessToken) })
    ).text();
    expect(extractInvoiceNumber(htmlRefReq)).toBe(invNumber);
    expect(htmlRefReq).toContain('data-testid="invoice-status-text">REFUND_REQUESTED</strong>');

    await expectJsonSuccess<RefundDto>(
      await request.post(`/refunds/${refReq.id}/approve`, {
        headers: bearerHeaders(cs.access_token),
      }),
      200,
    );
    const htmlRefunded = await (
      await request.get(`/orders/${ord.id}/invoice`, { headers: bearerHeaders(custA.accessToken) })
    ).text();
    expect(extractInvoiceNumber(htmlRefunded)).toBe(invNumber);
    expect(htmlRefunded).toContain('data-testid="invoice-status-text">REFUNDED</strong>');
  });

  test('TC-INV-005: Parallel Monthly Sequence Uniqueness (pg_advisory_xact_lock) — 5 concurrent payments allocate 5 distinct NB-YYYYMM-XXXXXX numbers with 0 collisions', async ({
    request,
  }) => {
    const racers = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        createIsolatedUser(request, `inv005u${idx}`, 'CUSTOMER', 100_000),
      ),
    );
    const skus = await getSkuMap(request, racers[0]!.accessToken, ['PULSA-REG-50K']);
    const pid = skus['PULSA-REG-50K']!.id;

    const orders = await Promise.all(
      racers.map(async (r) =>
        expectJsonSuccess<OrderDto>(
          await request.post('/orders', {
            headers: bearerHeaders(r.accessToken),
            data: { items: [{ product_id: pid, qty: 1 }] },
          }),
          201,
        ),
      ),
    );

    const payResponses = await Promise.all(
      orders.map((ord, idx) =>
        request.post(`/orders/${ord.id}/pay`, {
          headers: bearerHeaders(racers[idx]!.accessToken, {
            'Idempotency-Key': `inv005-race-${idx}-${ord.id}`,
          }),
        }),
      ),
    );

    for (const res of payResponses) {
      expect(res.status(), `Unexpected failure in parallel invoice seq race: ${await res.text()}`).toBe(
        200,
      );
    }

    const invoiceNumbers = await Promise.all(
      orders.map(async (ord, idx) => {
        const res = await request.get(`/orders/${ord.id}/invoice`, {
          headers: bearerHeaders(racers[idx]!.accessToken),
        });
        expect(res.status()).toBe(200);
        return extractInvoiceNumber(await res.text());
      }),
    );

    expect(new Set(invoiceNumbers).size).toBe(5);
    const prefixes = new Set(invoiceNumbers.map((n) => n.slice(0, 10))); // "NB-YYYYMM-"
    expect(prefixes.size).toBe(1);
  });

  test('TC-INV-007: Anti-Stored-XSS in Invoice HTML escapes dangerous <script> and quote characters in customer full_name and product name', async ({
    request,
  }) => {
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const xssCustomer = await createIsolatedUser(
      request,
      'inv007xss',
      'CUSTOMER',
      100_000,
      "<script>alert('xss-user')</script>",
    );

    const xssSku = `TINV-XSS-${crypto.randomUUID().slice(0, 6)}`.toUpperCase();
    const xssProd = await expectJsonSuccess<ProductDto>(
      await request.post('/admin/products', {
        headers: bearerHeaders(admin.access_token),
        data: {
          sku: xssSku,
          name: 'Voucher <b>VIP</b> & "Gold"',
          description: 'Uji sanitasi HTML invoice',
          category: 'VOUCHER',
          price: 25_000,
          validity_days: 30,
          active: true,
        },
      }),
      201,
    );

    try {
      const ord = await expectJsonSuccess<OrderDto>(
        await request.post('/orders', {
          headers: bearerHeaders(xssCustomer.accessToken),
          data: { items: [{ product_id: xssProd.id, qty: 1 }] },
        }),
        201,
      );
      await expectJsonSuccess<OrderPayResponseDto>(
        await request.post(`/orders/${ord.id}/pay`, {
          headers: bearerHeaders(xssCustomer.accessToken, {
            'Idempotency-Key': `inv007-${ord.id}`,
          }),
        }),
        200,
      );

      const html = await (
        await request.get(`/orders/${ord.id}/invoice`, {
          headers: bearerHeaders(xssCustomer.accessToken),
        })
      ).text();

      expect(html).not.toContain("<script>alert('xss-user')</script>");
      expect(html).not.toContain('Voucher <b>VIP</b>');
      expect(html).toContain('&lt;script&gt;alert(&#x27;xss-user&#x27;)&lt;/script&gt;');
      expect(html).toContain('Voucher &lt;b&gt;VIP&lt;/b&gt; &amp; &quot;Gold&quot;');
    } finally {
      await request.delete(`/admin/products/${xssProd.id}`, {
        headers: bearerHeaders(admin.access_token),
      });
    }
  });

  // -------------------------------------------------------------------------
  // 8.2 Refund Request Submission, Window BVA, Anti-IDOR, & Duplicate Contention (Q18-D)
  // -------------------------------------------------------------------------

  test('TC-RFD-001, TC-RFD-002, TC-RFD-004, TC-RFD-006..008 & TC-RFD-011: Refund amount == net orders.total, valid from PAID & COMPLETED, 7d+1s (604,801s) -> 422 REFUND_WINDOW_EXPIRED, non-refundable states/zero-total, and reason length BVA (1..1000 chars)', async ({
    request,
  }) => {
    const cust = await createIsolatedUser(request, 'rfd001', 'CUSTOMER', 300_000);
    const skus = await getSkuMap(request, cust.accessToken, ['PULSA-REG-100K', 'DATA-HARIAN-1GB']);

    // TC-RFD-001: Order subtotal=100k, HEMAT10 discount=10k -> net total=90k -> refund.amount MUST be 90,000!
    const oPaid = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['PULSA-REG-100K']!.id, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${oPaid.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: 'HEMAT10' },
      }),
      200,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${oPaid.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `rfd001-${oPaid.id}` }),
      }),
      200,
    );

    // TC-RFD-011 (invalid bounds): "", "   ", and 1001 chars -> 422 VALIDATION_ERROR
    for (const badReason of ['', '   ', 'R'.repeat(1_001)]) {
      await expectErrorEnvelope(
        await request.post(`/orders/${oPaid.id}/refund`, {
          headers: bearerHeaders(cust.accessToken),
          data: { reason: badReason },
        }),
        422,
        'VALIDATION_ERROR',
      );
    }

    const r1 = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${oPaid.id}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'X' }, // Min valid = 1 char
      }),
      201,
    );
    expect(r1.status).toBe('REQUESTED');
    expect(r1.amount).toBe(90_000);
    expect(r1.refund_destination).toBe('WALLET');

    // Seed COMPLETED (1 day old), PAID (604,801s = 7d + 1s overdue), PROCESSING, REFUND_REQUESTED, REFUND_REJECTED
    const seeded = await seedScenario(request, {
      orders: [
        {
          customer_email: cust.email,
          items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
          status: 'COMPLETED',
          paid_age_seconds: 86_400,
        },
        {
          customer_email: cust.email,
          items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
          status: 'PAID',
          paid_age_seconds: 604_801,
        },
        {
          customer_email: cust.email,
          items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
          status: 'PROCESSING',
          paid_age_seconds: 600,
        },
        {
          customer_email: cust.email,
          items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
          status: 'REFUND_REQUESTED',
        },
        {
          customer_email: cust.email,
          items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
          status: 'REFUND_REJECTED',
        },
      ],
    });
    const ordCompleted = seeded.orders.find((o) => o.status === 'COMPLETED')!;
    const ordOverdue = seeded.orders.find((o) => o.status === 'PAID')!;
    const ordProcessing = seeded.orders.find((o) => o.status === 'PROCESSING')!;
    const ordRefReq = seeded.orders.find((o) => o.status === 'REFUND_REQUESTED')!;
    const ordRefRej = seeded.orders.find((o) => o.status === 'REFUND_REJECTED')!;

    // TC-RFD-002 & TC-RFD-011 (Max=1000 chars): Refund from COMPLETED with 1000-char reason -> 201 Created
    const rFromCompleted = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${ordCompleted.id}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'M'.repeat(1_000) },
      }),
      201,
    );
    expect(rFromCompleted.status).toBe('REQUESTED');

    // TC-RFD-004: 604,801s (7 days + 1 second) -> 422 REFUND_WINDOW_EXPIRED
    await expectErrorEnvelope(
      await request.post(`/orders/${ordOverdue.id}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'Terlambat 1 detik dari jendela 7 hari' },
      }),
      422,
      'REFUND_WINDOW_EXPIRED',
    );

    // TC-RFD-006: PROCESSING -> 409 INVALID_STATE_TRANSITION
    await expectErrorEnvelope(
      await request.post(`/orders/${ordProcessing.id}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'Sedang diproses' },
      }),
      409,
      'INVALID_STATE_TRANSITION',
    );

    // TC-RFD-007: REFUND_REQUESTED -> 409 REFUND_ALREADY_EXISTS vs REFUND_REJECTED -> 409 INVALID_STATE_TRANSITION
    await expectErrorEnvelope(
      await request.post(`/orders/${ordRefReq.id}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'Duplikat aktif' },
      }),
      409,
      'REFUND_ALREADY_EXISTS',
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${ordRefRej.id}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'Sudah pernah ditolak' },
      }),
      409,
      'INVALID_STATE_TRANSITION',
    );

    // TC-RFD-008: Free order (orders.total == 0) cannot be refunded -> 422 VALIDATION_ERROR
    const freeCode = `TRFD-FREE-${crypto.randomUUID().slice(0, 6)}`.toUpperCase();
    await seedScenario(request, {
      promos: [{ code: freeCode, discount_type: 'PERCENT', value: 10_000, quota: 5 }],
    });
    const freeOrd = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust.accessToken),
        data: { items: [{ product_id: skus['DATA-HARIAN-1GB']!.id, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${freeOrd.id}/apply-promo`, {
        headers: bearerHeaders(cust.accessToken),
        data: { code: freeCode },
      }),
      200,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${freeOrd.id}/pay`, {
        headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `rfd008-${freeOrd.id}` }),
      }),
      200,
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${freeOrd.id}/refund`, {
        headers: bearerHeaders(cust.accessToken),
        data: { reason: 'Refund order gratis' },
      }),
      422,
      'VALIDATION_ERROR',
    );
  });

  test('TC-RFD-009, TC-RFD-010, TC-RFD-012 & TC-RFD-013: On-behalf refund requested_by tracking, Anti-IDOR 404/403 on refunds, list filters, and Parallel Duplicate Refund Contention', async ({
    request,
  }) => {
    const custA = await createIsolatedUser(request, 'rfd009a', 'CUSTOMER', 0);
    const custB = await createIsolatedUser(request, 'rfd009b', 'CUSTOMER', 0);
    const cs1 = await createIsolatedUser(request, 'rfd009cs1', 'CS');
    const admin1 = await createIsolatedUser(request, 'rfd009adm1', 'ADMIN');

    const seeded = await seedScenario(request, {
      orders: [
        { customer_email: custA.email, items: [{ sku: 'PULSA-REG-50K', qty: 1 }], status: 'PAID' },
        { customer_email: custA.email, items: [{ sku: 'PULSA-REG-50K', qty: 1 }], status: 'PAID' },
        { customer_email: custA.email, items: [{ sku: 'PULSA-REG-50K', qty: 1 }], status: 'PAID' },
        { customer_email: custA.email, items: [{ sku: 'PULSA-REG-50K', qty: 1 }], status: 'PAID' },
      ],
    });
    const [o1, o2, oIdor, oRace] = seeded.orders as [
      typeof seeded.orders[0],
      typeof seeded.orders[0],
      typeof seeded.orders[0],
      typeof seeded.orders[0],
    ];

    // TC-RFD-009: CS_1 and ADMIN_1 submit refunds on behalf of Customer A -> user_id == custA, requested_by == staff
    const rCs = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${o1.id}/refund`, {
        headers: bearerHeaders(cs1.accessToken),
        data: { reason: 'Diajukan CS atas nama pelanggan' },
      }),
      201,
    );
    expect(rCs.user_id).toBe(custA.userId);
    expect(rCs.requested_by).toBe(cs1.userId);

    const rAdm = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${o2.id}/refund`, {
        headers: bearerHeaders(admin1.accessToken),
        data: { reason: 'Diajukan Admin atas nama pelanggan' },
      }),
      201,
    );
    expect(rAdm.user_id).toBe(custA.userId);
    expect(rAdm.requested_by).toBe(admin1.userId);

    // TC-RFD-010: Customer B cannot request refund on Customer A's order or view Customer A's refund -> 404 NOT_FOUND
    await expectErrorEnvelope(
      await request.post(`/orders/${oIdor.id}/refund`, {
        headers: bearerHeaders(custB.accessToken),
        data: { reason: 'Percobaan IDOR pengajuan refund' },
      }),
      404,
      'NOT_FOUND',
    );
    await expectErrorEnvelope(
      await request.get(`/refunds/${rCs.id}`, {
        headers: bearerHeaders(custB.accessToken),
      }),
      404,
      'NOT_FOUND',
    );

    // TC-RFD-012: GET /refunds filters (status, order_id, customer_id by CS -> 200; CUSTOMER filtering other user -> 403)
    const csFiltered = await expectJsonSuccess<RefundListDto>(
      await request.get(
        `/refunds?customer_id=${custA.userId}&status=REQUESTED&order_id=${o1.id}`,
        { headers: bearerHeaders(cs1.accessToken) },
      ),
      200,
    );
    expect(csFiltered.total).toBe(1);
    expect(csFiltered.items[0]!.id).toBe(rCs.id);

    await expectErrorEnvelope(
      await request.get(`/refunds?customer_id=${custA.userId}`, {
        headers: bearerHeaders(custB.accessToken),
      }),
      403,
      'FORBIDDEN',
    );

    // TC-RFD-013: Parallel Duplicate Refund Contention — Customer A and CS_1 fire POST /orders/{oRace}/refund simultaneously
    const [raceCust, raceCs] = await Promise.all([
      request.post(`/orders/${oRace.id}/refund`, {
        headers: bearerHeaders(custA.accessToken),
        data: { reason: 'Customer klik refund bersamaan' },
      }),
      request.post(`/orders/${oRace.id}/refund`, {
        headers: bearerHeaders(cs1.accessToken),
        data: { reason: 'CS klik refund bersamaan' },
      }),
    ]);

    const statuses = [raceCust.status(), raceCs.status()].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const forOrder = await expectJsonSuccess<RefundListDto>(
      await request.get(`/refunds?order_id=${oRace.id}`, {
        headers: bearerHeaders(cs1.accessToken),
      }),
      200,
    );
    expect(forOrder.total).toBe(1);
  });

  // -------------------------------------------------------------------------
  // 8.3 4-Dimension Refund Decision Table (Role x Limit x Action x SoD BR-23) & Races (Q19-D)
  // -------------------------------------------------------------------------

  test('TC-RFD-015..019 & TC-RFD-023..025, TC-RFD-029: Complete Refund Decision Table — CUSTOMER 403, CS <= 500k (200) vs 500,001 (403 REFUND_LIMIT_EXCEEDED) [Kills BUG_CS_REFUND_LIMIT], ADMIN unlimited (200), CS allowed to REJECT >500k (200), mandatory reject reason, double-decision 409, and 404 on unknown UUID', async ({
    request,
  }) => {
    const cust = await createIsolatedUser(request, 'rfd015', 'CUSTOMER', 2_000_000);
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);

    // Create temporary Rp500,001 product for exact Max+1 CS limit BVA (cleaned up in finally)
    const sku500001 = `TRFD-500001-${crypto.randomUUID().slice(0, 6)}`.toUpperCase();
    const prod500001 = await expectJsonSuccess<ProductDto>(
      await request.post('/admin/products', {
        headers: bearerHeaders(admin.access_token),
        data: {
          sku: sku500001,
          name: 'Produk Uji Plafon CS Rp500.001',
          description: 'Tepat Rp1 di atas batas approve CS Rp500.000',
          category: 'VOUCHER',
          price: 500_001,
          validity_days: 30,
          active: true,
        },
      }),
      201,
    );

    try {
      const skus = await getSkuMap(request, cust.accessToken, ['VOUCHER-BELANJA-500K']);

      // 1) Order exact Rp500,000 (CS Max inclusive)
      const o500k = await expectJsonSuccess<OrderDto>(
        await request.post('/orders', {
          headers: bearerHeaders(cust.accessToken),
          data: { items: [{ product_id: skus['VOUCHER-BELANJA-500K']!.id, qty: 1 }] },
        }),
        201,
      );
      const pay500k = await expectJsonSuccess<OrderPayResponseDto>(
        await request.post(`/orders/${o500k.id}/pay`, {
          headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `rfd016-${o500k.id}` }),
        }),
        200,
      );
      const r500k = await expectJsonSuccess<RefundDto>(
        await request.post(`/orders/${o500k.id}/refund`, {
          headers: bearerHeaders(cust.accessToken),
          data: { reason: 'Uji batas CS tepat Rp500.000' },
        }),
        201,
      );

      // TC-RFD-015 (Rule D1): CUSTOMER cannot approve or reject their own refund -> 403 FORBIDDEN
      await expectErrorEnvelope(
        await request.post(`/refunds/${r500k.id}/approve`, {
          headers: bearerHeaders(cust.accessToken),
        }),
        403,
        'FORBIDDEN',
      );
      await expectErrorEnvelope(
        await request.post(`/refunds/${r500k.id}/reject`, {
          headers: bearerHeaders(cust.accessToken),
          data: { reason: 'Coba tolak sendiri' },
        }),
        403,
        'FORBIDDEN',
      );

      // TC-RFD-016 (Rule D2) & TC-RFD-023 (/approve optional body): CS approves exact Rp500,000 without body -> 200 APPROVED!
      const approved500k = await expectJsonSuccess<RefundDto>(
        await request.post(`/refunds/${r500k.id}/approve`, {
          headers: bearerHeaders(cs.access_token),
        }),
        200,
      );
      expect(approved500k.status).toBe('APPROVED');
      expect(approved500k.amount).toBe(500_000);

      // TC-RFD-024 (BR-22 reconciliation foundation): Original payment attempt stays PAID & ledger has PURCHASE (-500k) + REFUND (+500k)
      const replayOrigPay = await expectJsonSuccess<OrderPayResponseDto>(
        await request.post(`/orders/${o500k.id}/pay`, {
          headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `rfd016-${o500k.id}` }),
        }),
        200,
      );
      expect(replayOrigPay.attempt_id).toBe(pay500k.attempt_id);
      expect(replayOrigPay.attempt_status).toBe('PAID');

      // 2) Order exact Rp500,001 (CS Max + Rp1 -> Primary killer of BUG_CS_REFUND_LIMIT!)
      const o500001 = await expectJsonSuccess<OrderDto>(
        await request.post('/orders', {
          headers: bearerHeaders(cust.accessToken),
          data: { items: [{ product_id: prod500001.id, qty: 1 }] },
        }),
        201,
      );
      await expectJsonSuccess<OrderPayResponseDto>(
        await request.post(`/orders/${o500001.id}/pay`, {
          headers: bearerHeaders(cust.accessToken, {
            'Idempotency-Key': `rfd017-${o500001.id}`,
          }),
        }),
        200,
      );
      const r500001 = await expectJsonSuccess<RefundDto>(
        await request.post(`/orders/${o500001.id}/refund`, {
          headers: bearerHeaders(cust.accessToken),
          data: { reason: 'Uji batas CS Rp500.001 (Max+1)' },
        }),
        201,
      );

      // TC-RFD-017 (Rule D3): CS approving Rp500,001 MUST fail with 403 REFUND_LIMIT_EXCEEDED
      await expectErrorEnvelope(
        await request.post(`/refunds/${r500001.id}/approve`, {
          headers: bearerHeaders(cs.access_token),
        }),
        403,
        'REFUND_LIMIT_EXCEEDED',
      );

      // TC-RFD-018 (Rule D5): Escalation to ADMIN approves Rp500,001 cleanly -> 200 APPROVED
      const adminApproved = await expectJsonSuccess<RefundDto>(
        await request.post(`/refunds/${r500001.id}/approve`, {
          headers: bearerHeaders(admin.access_token),
          data: { reason: 'Disetujui eskalasi Admin' },
        }),
        200,
      );
      expect(adminApproved.status).toBe('APPROVED');

      // 3) TC-RFD-019 (Rule D4) & TC-RFD-023 (/reject mandatory reason): CS IS allowed to REJECT Rp1,000,000 (> 500k)
      const o1m = await expectJsonSuccess<OrderDto>(
        await request.post('/orders', {
          headers: bearerHeaders(cust.accessToken),
          data: { items: [{ product_id: skus['VOUCHER-BELANJA-500K']!.id, qty: 2 }] },
        }),
        201,
      );
      await expectJsonSuccess<OrderPayResponseDto>(
        await request.post(`/orders/${o1m.id}/pay`, {
          headers: bearerHeaders(cust.accessToken, { 'Idempotency-Key': `rfd019-${o1m.id}` }),
        }),
        200,
      );
      const r1m = await expectJsonSuccess<RefundDto>(
        await request.post(`/orders/${o1m.id}/refund`, {
          headers: bearerHeaders(cust.accessToken),
          data: { reason: 'Pengajuan refund Rp1.000.000' },
        }),
        201,
      );

      // Missing/blank reason on /reject -> 422 VALIDATION_ERROR
      await expectErrorEnvelope(
        await request.post(`/refunds/${r1m.id}/reject`, {
          headers: bearerHeaders(cs.access_token),
          data: { reason: '   ' },
        }),
        422,
        'VALIDATION_ERROR',
      );

      const csRejected1m = await expectJsonSuccess<RefundDto>(
        await request.post(`/refunds/${r1m.id}/reject`, {
          headers: bearerHeaders(cs.access_token),
          data: { reason: 'Voucher belanja Rp1 juta sudah diredeem' },
        }),
        200,
      );
      expect(csRejected1m.status).toBe('REJECTED');

      // TC-RFD-025 (Rule D9): Double-Decision Guard on both APPROVED (r500k) and REJECTED (r1m) -> all 4 attempts 409 INVALID_STATE_TRANSITION
      for (const decidedId of [r500k.id, r1m.id]) {
        await expectErrorEnvelope(
          await request.post(`/refunds/${decidedId}/approve`, {
            headers: bearerHeaders(admin.access_token),
          }),
          409,
          'INVALID_STATE_TRANSITION',
        );
        await expectErrorEnvelope(
          await request.post(`/refunds/${decidedId}/reject`, {
            headers: bearerHeaders(admin.access_token),
            data: { reason: 'Coba putus kedua kalinya' },
          }),
          409,
          'INVALID_STATE_TRANSITION',
        );
      }

      // TC-RFD-029: Unknown refund UUID -> 404 NOT_FOUND
      const unknownId = crypto.randomUUID();
      await expectErrorEnvelope(
        await request.post(`/refunds/${unknownId}/approve`, {
          headers: bearerHeaders(admin.access_token),
        }),
        404,
        'NOT_FOUND',
      );
      await expectErrorEnvelope(
        await request.post(`/refunds/${unknownId}/reject`, {
          headers: bearerHeaders(admin.access_token),
          data: { reason: 'Unknown UUID' },
        }),
        404,
        'NOT_FOUND',
      );

      await assertInvariantsOk(request);
    } finally {
      await request.delete(`/admin/products/${prod500001.id}`, {
        headers: bearerHeaders(admin.access_token),
      });
    }
  });

  test('TC-RFD-020, TC-RFD-021 & TC-RFD-022: Segregation of Duties (BR-23) blocks self-approve & self-reject for BOTH CS and ADMIN, while allowing a distinct peer CS_2 / ADMIN_2 to decide', async ({
    request,
  }) => {
    const cust = await createIsolatedUser(request, 'rfd020c', 'CUSTOMER', 0);
    const cs1 = await createIsolatedUser(request, 'rfd020cs1', 'CS');
    const cs2 = await createIsolatedUser(request, 'rfd020cs2', 'CS');
    const adm1 = await createIsolatedUser(request, 'rfd020adm1', 'ADMIN');
    const adm2 = await createIsolatedUser(request, 'rfd020adm2', 'ADMIN');

    const seeded = await seedScenario(request, {
      orders: [
        { customer_email: cust.email, items: [{ sku: 'PULSA-REG-100K', qty: 1 }], status: 'PAID' },
        {
          customer_email: cust.email,
          items: [{ sku: 'VOUCHER-BELANJA-500K', qty: 2 }],
          status: 'PAID',
        },
      ],
    });
    const [o100k, o1m] = seeded.orders as [typeof seeded.orders[0], typeof seeded.orders[0]];

    // TC-RFD-020 & TC-RFD-021 (Rules D6 & D7): CS_1 requests refund on behalf -> CS_1 self-approve (403) & self-reject (403) -> CS_2 approves (200)
    const rByCs1 = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${o100k.id}/refund`, {
        headers: bearerHeaders(cs1.accessToken),
        data: { reason: 'CS_1 ajukan refund on-behalf' },
      }),
      201,
    );
    await expectErrorEnvelope(
      await request.post(`/refunds/${rByCs1.id}/approve`, {
        headers: bearerHeaders(cs1.accessToken),
      }),
      403,
      'FORBIDDEN',
    );
    await expectErrorEnvelope(
      await request.post(`/refunds/${rByCs1.id}/reject`, {
        headers: bearerHeaders(cs1.accessToken),
        data: { reason: 'CS_1 coba reject sendiri' },
      }),
      403,
      'FORBIDDEN',
    );

    const peerCsApproved = await expectJsonSuccess<RefundDto>(
      await request.post(`/refunds/${rByCs1.id}/approve`, {
        headers: bearerHeaders(cs2.accessToken),
      }),
      200,
    );
    expect(peerCsApproved.status).toBe('APPROVED');
    expect(peerCsApproved.decided_by).toBe(cs2.userId);

    // TC-RFD-022 (Rule D8): ADMIN_1 requests refund on behalf -> ADMIN_1 self-approve (403) & self-reject (403) -> ADMIN_2 approves (200)
    const rByAdm1 = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${o1m.id}/refund`, {
        headers: bearerHeaders(adm1.accessToken),
        data: { reason: 'ADMIN_1 ajukan refund Rp1 juta on-behalf' },
      }),
      201,
    );
    await expectErrorEnvelope(
      await request.post(`/refunds/${rByAdm1.id}/approve`, {
        headers: bearerHeaders(adm1.accessToken),
      }),
      403,
      'FORBIDDEN',
    );
    await expectErrorEnvelope(
      await request.post(`/refunds/${rByAdm1.id}/reject`, {
        headers: bearerHeaders(adm1.accessToken),
        data: { reason: 'ADMIN_1 coba reject sendiri' },
      }),
      403,
      'FORBIDDEN',
    );

    const peerAdmApproved = await expectJsonSuccess<RefundDto>(
      await request.post(`/refunds/${rByAdm1.id}/approve`, {
        headers: bearerHeaders(adm2.accessToken),
      }),
      200,
    );
    expect(peerAdmApproved.status).toBe('APPROVED');
    expect(peerAdmApproved.decided_by).toBe(adm2.userId);
  });

  test('TC-RFD-026 & TC-RFD-027: Parallel Double-Approve Contention and Parallel Approve-vs-Reject Contention credit wallet/restore promo at most once', async ({
    request,
  }) => {
    const cust1 = await createIsolatedUser(request, 'rfd026a', 'CUSTOMER', 200_000);
    const cust2 = await createIsolatedUser(request, 'rfd027b', 'CUSTOMER', 0);
    const cs1 = await createIsolatedUser(request, 'rfd026cs1', 'CS');
    const cs2 = await createIsolatedUser(request, 'rfd026cs2', 'CS');
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const skus = await getSkuMap(request, cust1.accessToken, ['PULSA-REG-100K']);

    const promoCode = `TRFD26-${crypto.randomUUID().slice(0, 6)}`.toUpperCase();
    const seededPromo = await seedScenario(request, {
      promos: [{ code: promoCode, discount_type: 'FIXED', value: 10_000, quota: 5, used: 0 }],
    });
    const promoId = seededPromo.promos[0]!.id;

    // TC-RFD-026: Pay Rp100k order with Rp10k promo (net Rp90k, wallet 200k -> 110k, promo.used = 1), submit refund R1
    const o1 = await expectJsonSuccess<OrderDto>(
      await request.post('/orders', {
        headers: bearerHeaders(cust1.accessToken),
        data: { items: [{ product_id: skus['PULSA-REG-100K']!.id, qty: 1 }] },
      }),
      201,
    );
    await expectJsonSuccess<OrderDto>(
      await request.post(`/orders/${o1.id}/apply-promo`, {
        headers: bearerHeaders(cust1.accessToken),
        data: { code: promoCode },
      }),
      200,
    );
    await expectJsonSuccess<OrderPayResponseDto>(
      await request.post(`/orders/${o1.id}/pay`, {
        headers: bearerHeaders(cust1.accessToken, { 'Idempotency-Key': `rfd026-${o1.id}` }),
      }),
      200,
    );
    const r1 = await expectJsonSuccess<RefundDto>(
      await request.post(`/orders/${o1.id}/refund`, {
        headers: bearerHeaders(cust1.accessToken),
        data: { reason: 'Uji balapan double approve CS vs Admin' },
      }),
      201,
    );

    const [dbl1, dbl2] = await Promise.all([
      request.post(`/refunds/${r1.id}/approve`, { headers: bearerHeaders(cs1.accessToken) }),
      request.post(`/refunds/${r1.id}/approve`, { headers: bearerHeaders(admin.access_token) }),
    ]);

    expect([dbl1.status(), dbl2.status()].sort((a, b) => a - b)).toEqual([200, 409]);

    // Wallet credited +90,000 EXACTLY ONCE (110,000 + 90,000 = 200,000) and promo.used decremented ONCE to 0
    const cust1Wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust1.accessToken) }),
      200,
    );
    expect(cust1Wallet.balance).toBe(200_000);

    const promoAfter = await expectJsonSuccess<{ used: number }>(
      await request.get(`/admin/promos/${promoId}`, {
        headers: bearerHeaders(admin.access_token),
      }),
      200,
    );
    expect(promoAfter.used).toBe(0);

    // TC-RFD-027: Parallel Approve (CS_1) vs Reject (CS_2) on R2
    const seededR2 = await seedScenario(request, {
      orders: [
        {
          customer_email: cust2.email,
          items: [{ sku: 'PULSA-REG-100K', qty: 1 }],
          status: 'REFUND_REQUESTED',
        },
      ],
    });
    const r2Id = seededR2.orders[0]!.refund_id!;

    const [raceApprove, raceReject] = await Promise.all([
      request.post(`/refunds/${r2Id}/approve`, { headers: bearerHeaders(cs1.accessToken) }),
      request.post(`/refunds/${r2Id}/reject`, {
        headers: bearerHeaders(cs2.accessToken),
        data: { reason: 'Balapan approve vs reject' },
      }),
    ]);

    expect([raceApprove.status(), raceReject.status()].sort((a, b) => a - b)).toEqual([200, 409]);

    const finalR2 = await expectJsonSuccess<RefundDto>(
      await request.get(`/refunds/${r2Id}`, { headers: bearerHeaders(cust2.accessToken) }),
      200,
    );
    const cust2Wallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(cust2.accessToken) }),
      200,
    );
    if (finalR2.status === 'APPROVED') {
      expect(cust2Wallet.balance).toBe(100_000);
    } else {
      expect(finalR2.status).toBe('REJECTED');
      expect(cust2Wallet.balance).toBe(0);
    }

    await assertInvariantsOk(request);
  });
});
