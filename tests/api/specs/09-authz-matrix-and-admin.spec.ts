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

interface UserAdminDto {
  id: string;
  email: string;
  full_name: string;
  role: 'CUSTOMER' | 'CS' | 'ADMIN';
  status: 'ACTIVE' | 'SUSPENDED';
  failed_login_count: number;
  locked_until: string | null;
}

interface UserListDto {
  items: Array<Record<string, unknown>>;
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

interface AuditLogDto {
  id: string;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before_payload: Record<string, unknown> | null;
  after_payload: Record<string, unknown> | null;
  created_at: string;
}

interface AuditLogListDto {
  items: AuditLogDto[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

async function createIsolatedUser(
  ctx: APIRequestContext,
  prefix: string,
  role: 'CUSTOMER' | 'CS' | 'ADMIN' = 'CUSTOMER',
  initialBalance = 0,
): Promise<{ userId: string; email: string; accessToken: string }> {
  const email = `${prefix}.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
  const seeded = await seedScenario(ctx, {
    users: [
      {
        key: prefix,
        email,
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

const DUMMY_UUID = '00000000-0000-4000-8000-000000000001';

const ALL_34_BEARER_PROTECTED_ENDPOINTS: ReadonlyArray<{
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: Record<string, unknown>;
}> = [
  // Auth (2)
  { method: 'GET', path: '/me' },
  {
    method: 'POST',
    path: '/auth/change-password',
    body: { current_password: 'Password123', new_password: 'NewPassword123' },
  },
  // Products (5)
  { method: 'GET', path: '/products' },
  { method: 'GET', path: `/products/${DUMMY_UUID}` },
  {
    method: 'POST',
    path: '/admin/products',
    body: {
      sku: 'RBAC-SKU-01',
      name: 'RBAC Product',
      category: 'DATA',
      price: 10_000,
      validity_days: 7,
    },
  },
  {
    method: 'PUT',
    path: `/admin/products/${DUMMY_UUID}`,
    body: {
      sku: 'RBAC-SKU-01',
      name: 'RBAC Product',
      category: 'DATA',
      price: 10_000,
      validity_days: 7,
      active: true,
    },
  },
  { method: 'DELETE', path: `/admin/products/${DUMMY_UUID}` },
  // Promos (5)
  { method: 'GET', path: '/admin/promos' },
  { method: 'GET', path: `/admin/promos/${DUMMY_UUID}` },
  {
    method: 'POST',
    path: '/admin/promos',
    body: {
      code: 'RBAC10',
      discount_type: 'PERCENT',
      value: 1_000,
      quota: 10,
      valid_from: '2025-01-01T00:00:00Z',
      valid_to: '2030-12-31T23:59:59Z',
    },
  },
  {
    method: 'PUT',
    path: `/admin/promos/${DUMMY_UUID}`,
    body: {
      code: 'RBAC10',
      discount_type: 'PERCENT',
      value: 1_000,
      quota: 10,
      valid_from: '2025-01-01T00:00:00Z',
      valid_to: '2030-12-31T23:59:59Z',
      active: true,
    },
  },
  { method: 'DELETE', path: `/admin/promos/${DUMMY_UUID}` },
  // Wallet (3)
  { method: 'GET', path: '/me/wallet' },
  { method: 'GET', path: '/me/ledger' },
  { method: 'POST', path: '/wallet/topup', body: { amount: 10_000 } },
  // Orders (9)
  { method: 'POST', path: '/orders', body: { items: [{ product_id: DUMMY_UUID, qty: 1 }] } },
  { method: 'GET', path: '/orders' },
  { method: 'GET', path: `/orders/${DUMMY_UUID}` },
  { method: 'POST', path: `/orders/${DUMMY_UUID}/submit` },
  { method: 'POST', path: `/orders/${DUMMY_UUID}/apply-promo`, body: { code: 'HEMAT10' } },
  { method: 'DELETE', path: `/orders/${DUMMY_UUID}/promo` },
  { method: 'POST', path: `/orders/${DUMMY_UUID}/pay` },
  { method: 'POST', path: `/orders/${DUMMY_UUID}/cancel` },
  { method: 'POST', path: `/orders/${DUMMY_UUID}/status`, body: { status: 'PROCESSING' } },
  // Invoices & Refunds (6)
  { method: 'GET', path: `/orders/${DUMMY_UUID}/invoice` },
  { method: 'POST', path: `/orders/${DUMMY_UUID}/refund`, body: { reason: 'RBAC test' } },
  { method: 'GET', path: '/refunds' },
  { method: 'GET', path: `/refunds/${DUMMY_UUID}` },
  { method: 'POST', path: `/refunds/${DUMMY_UUID}/approve` },
  { method: 'POST', path: `/refunds/${DUMMY_UUID}/reject`, body: { reason: 'RBAC test' } },
  // Admin & Staff Customer Directory (4)
  { method: 'GET', path: '/admin/users' },
  { method: 'PATCH', path: `/admin/users/${DUMMY_UUID}`, body: { status: 'SUSPENDED' } },
  { method: 'GET', path: '/admin/audit-logs' },
  { method: 'GET', path: '/customers' },
];

const ALL_8_TEST_HOOK_ENDPOINTS: ReadonlyArray<{
  method: 'GET' | 'POST';
  path: string;
}> = [
  { method: 'POST', path: '/test/reset' },
  { method: 'POST', path: '/test/seed' },
  { method: 'POST', path: '/test/clock' },
  { method: 'POST', path: '/test/run-expiry' },
  { method: 'POST', path: '/test/payment-mode' },
  { method: 'GET', path: '/test/invariants' },
  { method: 'GET', path: '/test/bugs' },
  { method: 'POST', path: '/test/bugs' },
];

test.describe('Module 9 — Full AUTHZ_MATRIX (49 Operations, Anti-IDOR BR-07) & Admin/Audit Management (Q20-D & Q21-D)', () => {
  // -------------------------------------------------------------------------
  // 9.1 Declarative Data-Driven Full AUTHZ_MATRIX & Anti-IDOR Sweep (Q20-D)
  // -------------------------------------------------------------------------

  test('TC-RBAC-001 & TC-RBAC-021: Anonymous sweep across all 34 Bearer-protected endpoints (34 + 15 non-Bearer = 49 total ops) and malformed Authorization schemes all return 401 UNAUTHORIZED', async ({
    request,
  }) => {
    expect(ALL_34_BEARER_PROTECTED_ENDPOINTS).toHaveLength(34);

    for (const ep of ALL_34_BEARER_PROTECTED_ENDPOINTS) {
      const res = await request.fetch(ep.path, {
        method: ep.method,
        data: ep.body,
      });
      await expectErrorEnvelope(res, 401, 'UNAUTHORIZED');
    }

    // TC-RBAC-021: Malformed Authorization schemes (Basic, Token, empty Bearer)
    for (const badHeader of ['Basic dXNlcjpwYXNz', 'Token abc123', 'Bearer', 'Bearer   ']) {
      const res = await request.get('/me', {
        headers: { Authorization: badHeader },
      });
      await expectErrorEnvelope(res, 401, 'UNAUTHORIZED');
    }
  });

  test('TC-RBAC-002, TC-RBAC-003, TC-RBAC-004 & TC-RBAC-005: Strict Anti-IDOR (BR-07) — Customer A gets 404 NOT_FOUND on Customer B GET /orders/{id} [Kills BUG_IDOR_ORDER], all 6 order mutations, invoice, & refund detail; gets 0 leaked rows on list and 403 FORBIDDEN on ?customer_id=B', async ({
    request,
  }) => {
    const custA = await createIsolatedUser(request, 'rbac002a', 'CUSTOMER', 200_000);
    const custB = await createIsolatedUser(request, 'rbac002b', 'CUSTOMER', 200_000);

    const seededB = await seedScenario(request, {
      orders: [
        { customer_email: custB.email, items: [{ sku: 'PULSA-REG-50K', qty: 1 }], status: 'DRAFT' },
        {
          customer_email: custB.email,
          items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
          status: 'PENDING_PAYMENT',
        },
        { customer_email: custB.email, items: [{ sku: 'PULSA-REG-50K', qty: 1 }], status: 'PAID' },
        {
          customer_email: custB.email,
          items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
          status: 'REFUND_REQUESTED',
        },
      ],
    });
    const ordBDraft = seededB.orders.find((o) => o.status === 'DRAFT')!;
    const ordBPending = seededB.orders.find((o) => o.status === 'PENDING_PAYMENT')!;
    const ordBPaid = seededB.orders.find((o) => o.status === 'PAID')!;
    const ordBRefundReq = seededB.orders.find((o) => o.status === 'REFUND_REQUESTED')!;

    // TC-RBAC-002: Primary killer of BUG_IDOR_ORDER — MUST return 404 NOT_FOUND (never 200 and never 403!)
    await expectErrorEnvelope(
      await request.get(`/orders/${ordBPaid.id}`, {
        headers: bearerHeaders(custA.accessToken),
      }),
      404,
      'NOT_FOUND',
    );

    // TC-RBAC-003: All 6 mutation endpoints on Customer B's orders return 404 NOT_FOUND without mutating B's state
    await expectErrorEnvelope(
      await request.post(`/orders/${ordBDraft.id}/submit`, {
        headers: bearerHeaders(custA.accessToken),
      }),
      404,
      'NOT_FOUND',
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${ordBPending.id}/apply-promo`, {
        headers: bearerHeaders(custA.accessToken),
        data: { code: 'HEMAT10' },
      }),
      404,
      'NOT_FOUND',
    );
    await expectErrorEnvelope(
      await request.delete(`/orders/${ordBPending.id}/promo`, {
        headers: bearerHeaders(custA.accessToken),
      }),
      404,
      'NOT_FOUND',
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${ordBPending.id}/pay`, {
        headers: bearerHeaders(custA.accessToken, {
          'Idempotency-Key': `idor-pay-${crypto.randomUUID()}`,
        }),
      }),
      404,
      'NOT_FOUND',
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${ordBPending.id}/cancel`, {
        headers: bearerHeaders(custA.accessToken),
      }),
      404,
      'NOT_FOUND',
    );
    await expectErrorEnvelope(
      await request.post(`/orders/${ordBPaid.id}/refund`, {
        headers: bearerHeaders(custA.accessToken),
        data: { reason: 'IDOR refund attempt' },
      }),
      404,
      'NOT_FOUND',
    );

    // Verify Customer B's orders were untouched
    expect(
      (
        await expectJsonSuccess<{ status: string }>(
          await request.get(`/orders/${ordBDraft.id}`, {
            headers: bearerHeaders(custB.accessToken),
          }),
          200,
        )
      ).status,
    ).toBe('DRAFT');
    expect(
      (
        await expectJsonSuccess<{ status: string }>(
          await request.get(`/orders/${ordBPending.id}`, {
            headers: bearerHeaders(custB.accessToken),
          }),
          200,
        )
      ).status,
    ).toBe('PENDING_PAYMENT');

    // TC-RBAC-004: Invoice HTML and Refund Detail belonging to Customer B -> 404 NOT_FOUND
    await expectErrorEnvelope(
      await request.get(`/orders/${ordBPaid.id}/invoice`, {
        headers: bearerHeaders(custA.accessToken),
      }),
      404,
      'NOT_FOUND',
    );
    await expectErrorEnvelope(
      await request.get(`/refunds/${ordBRefundReq.refund_id!}`, {
        headers: bearerHeaders(custA.accessToken),
      }),
      404,
      'NOT_FOUND',
    );

    // TC-RBAC-005: Unfiltered collection GET /orders & GET /refunds leaks 0 rows of Customer B;
    // explicit ?customer_id=<custB> returns 403 FORBIDDEN
    const aOrders = await expectJsonSuccess<{ items: Array<{ user_id: string }> }>(
      await request.get('/orders', { headers: bearerHeaders(custA.accessToken) }),
      200,
    );
    expect(aOrders.items).toHaveLength(0);

    const aRefunds = await expectJsonSuccess<{ items: Array<{ user_id: string }> }>(
      await request.get('/refunds', { headers: bearerHeaders(custA.accessToken) }),
      200,
    );
    expect(aRefunds.items).toHaveLength(0);

    await expectErrorEnvelope(
      await request.get(`/orders?customer_id=${custB.userId}`, {
        headers: bearerHeaders(custA.accessToken),
      }),
      403,
      'FORBIDDEN',
    );
    await expectErrorEnvelope(
      await request.get(`/refunds?customer_id=${custB.userId}`, {
        headers: bearerHeaders(custA.accessToken),
      }),
      403,
      'FORBIDDEN',
    );
  });

  test('TC-RBAC-006..013: Role-Based Access Control Matrix across CUSTOMER, CS, and ADMIN over Admin Products (3), Admin Promos (5), Admin Users/Audit (3), Staff Ops (4), and Personal Customer Wallet (3)', async ({
    request,
  }) => {
    const cust = await createIsolatedUser(request, 'rbac006c', 'CUSTOMER', 100_000);
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);

    const seeded = await seedScenario(request, {
      orders: [
        {
          customer_email: cust.email,
          items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
          status: 'REFUND_REQUESTED',
        },
      ],
    });
    const ordId = seeded.orders[0]!.id;
    const refundId = seeded.orders[0]!.refund_id!;

    const adminOnlyEndpoints: ReadonlyArray<{
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      path: string;
      body?: Record<string, unknown>;
    }> = [
      // TC-RBAC-006: 3 Admin Product endpoints
      {
        method: 'POST',
        path: '/admin/products',
        body: {
          sku: 'RBAC-DENY-01',
          name: 'Deny Product',
          category: 'DATA',
          price: 10_000,
          validity_days: 7,
        },
      },
      {
        method: 'PUT',
        path: `/admin/products/${DUMMY_UUID}`,
        body: {
          sku: 'RBAC-DENY-01',
          name: 'Deny Product',
          category: 'DATA',
          price: 10_000,
          validity_days: 7,
          active: true,
        },
      },
      { method: 'DELETE', path: `/admin/products/${DUMMY_UUID}` },
      // TC-RBAC-007: 5 Admin Promo endpoints
      { method: 'GET', path: '/admin/promos' },
      { method: 'GET', path: `/admin/promos/${DUMMY_UUID}` },
      {
        method: 'POST',
        path: '/admin/promos',
        body: {
          code: 'RBACDENY',
          discount_type: 'PERCENT',
          value: 500,
          quota: 5,
          valid_from: '2025-01-01T00:00:00Z',
          valid_to: '2030-12-31T23:59:59Z',
        },
      },
      {
        method: 'PUT',
        path: `/admin/promos/${DUMMY_UUID}`,
        body: {
          code: 'RBACDENY',
          discount_type: 'PERCENT',
          value: 500,
          quota: 5,
          valid_from: '2025-01-01T00:00:00Z',
          valid_to: '2030-12-31T23:59:59Z',
          active: true,
        },
      },
      { method: 'DELETE', path: `/admin/promos/${DUMMY_UUID}` },
      // TC-RBAC-008: 3 Admin User & Audit Log endpoints
      { method: 'GET', path: '/admin/users' },
      { method: 'PATCH', path: `/admin/users/${cust.userId}`, body: { status: 'SUSPENDED' } },
      { method: 'GET', path: '/admin/audit-logs' },
    ];

    // TC-RBAC-006..008 (CUSTOMER -> 403) & TC-RBAC-010 (CS -> 403 across all 11 ADMIN-exclusive endpoints)
    for (const ep of adminOnlyEndpoints) {
      await expectErrorEnvelope(
        await request.fetch(ep.path, {
          method: ep.method,
          headers: bearerHeaders(cust.accessToken),
          data: ep.body,
        }),
        403,
        'FORBIDDEN',
      );
      await expectErrorEnvelope(
        await request.fetch(ep.path, {
          method: ep.method,
          headers: bearerHeaders(cs.access_token),
          data: ep.body,
        }),
        403,
        'FORBIDDEN',
      );
    }

    // TC-RBAC-009: CUSTOMER rejected with 403 FORBIDDEN on all 4 staff operational endpoints
    const staffEndpoints: ReadonlyArray<{
      method: 'GET' | 'POST';
      path: string;
      body?: Record<string, unknown>;
    }> = [
      { method: 'GET', path: '/customers' },
      { method: 'POST', path: `/orders/${ordId}/status`, body: { status: 'PROCESSING' } },
      { method: 'POST', path: `/refunds/${refundId}/approve` },
      { method: 'POST', path: `/refunds/${refundId}/reject`, body: { reason: 'Deny' } },
    ];
    for (const ep of staffEndpoints) {
      await expectErrorEnvelope(
        await request.fetch(ep.path, {
          method: ep.method,
          headers: bearerHeaders(cust.accessToken),
          data: ep.body,
        }),
        403,
        'FORBIDDEN',
      );
    }

    // TC-RBAC-011 & TC-RBAC-012: Both CS and ADMIN are rejected with 403 FORBIDDEN on all 3 personal customer wallet endpoints
    const customerWalletEndpoints: ReadonlyArray<{
      method: 'GET' | 'POST';
      path: string;
      body?: Record<string, unknown>;
    }> = [
      { method: 'GET', path: '/me/wallet' },
      { method: 'GET', path: '/me/ledger' },
      { method: 'POST', path: '/wallet/topup', body: { amount: 10_000 } },
    ];
    for (const staffToken of [cs.access_token, admin.access_token]) {
      for (const ep of customerWalletEndpoints) {
        await expectErrorEnvelope(
          await request.fetch(ep.path, {
            method: ep.method,
            headers: bearerHeaders(staffToken),
            data: ep.body,
          }),
          403,
          'FORBIDDEN',
        );
      }
    }

    // TC-RBAC-013: Both CS and ADMIN get 200 OK reading customer directory, orders, order detail, invoice, refunds, and refund detail
    for (const staffToken of [cs.access_token, admin.access_token]) {
      for (const readPath of [
        '/customers',
        '/orders',
        `/orders/${ordId}`,
        `/orders/${ordId}/invoice`,
        '/refunds',
        `/refunds/${refundId}`,
      ]) {
        const res = await request.get(readPath, { headers: bearerHeaders(staffToken) });
        expect(res.status(), `Expected 200 for staff on ${readPath}`).toBe(200);
      }
    }
  });

  test('TC-RBAC-014, TC-RBAC-015, TC-RBAC-019 & TC-RBAC-020: Stealth 404 guard on all 8 /test/* endpoints without/wrong X-Test-Secret (even with ADMIN Bearer), public endpoints with/without Bearer, and webhook ignoring ADMIN Bearer without HMAC', async ({
    request,
  }) => {
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);

    // TC-RBAC-014 (missing X-Test-Secret + ADMIN Bearer) & TC-RBAC-015 (wrong X-Test-Secret) -> all 8 return 404 NOT_FOUND
    for (const ep of ALL_8_TEST_HOOK_ENDPOINTS) {
      await expectErrorEnvelope(
        await request.fetch(ep.path, {
          method: ep.method,
          headers: bearerHeaders(admin.access_token),
          data: ep.method === 'POST' ? {} : undefined,
        }),
        404,
        'NOT_FOUND',
      );
      await expectErrorEnvelope(
        await request.fetch(ep.path, {
          method: ep.method,
          headers: bearerHeaders(admin.access_token, { 'X-Test-Secret': 'salah-tipis-123' }),
          data: ep.method === 'POST' ? {} : undefined,
        }),
        404,
        'NOT_FOUND',
      );
    }

    // TC-RBAC-019: Public endpoints (/health, /version, /auth/register, /auth/login) work both anonymously and when carrying a Bearer header
    for (const hdrs of [undefined, bearerHeaders(admin.access_token)]) {
      expect((await request.get('/health', { headers: hdrs })).status()).toBe(200);
      expect((await request.get('/version', { headers: hdrs })).status()).toBe(200);
      expect(
        (
          await request.post('/auth/register', {
            headers: hdrs,
            data: {
              email: `pub.${crypto.randomUUID().slice(0, 8)}@nusabill.test`,
              password: 'Password123',
              full_name: 'Public Reg Check',
            },
          })
        ).status(),
      ).toBe(201);
      expect(
        (
          await request.post('/auth/login', {
            headers: hdrs,
            data: { email: TEST_ENV.baselineEmails.customer, password: TEST_ENV.defaultPassword },
          })
        ).status(),
      ).toBe(200);
    }

    // TC-RBAC-020: POST /payments/callback ignores ADMIN Bearer JWT when X-Webhook-Signature is missing/invalid
    await expectErrorEnvelope(
      await request.post('/payments/callback', {
        headers: bearerHeaders(admin.access_token),
        data: {
          provider_event_id: `evt-rbac020-${crypto.randomUUID()}`,
          status: 'PAID',
        },
      }),
      401,
      'WEBHOOK_SIGNATURE_INVALID',
    );
  });

  test('TC-RBAC-017 & TC-RBAC-018: Mid-Session SUSPENDED Kill-Switch immediately blocks active unexpired JWTs for CUSTOMER, CS, and peer ADMIN_2 with 403 FORBIDDEN', async ({
    request,
  }) => {
    const admin1 = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const custX = await createIsolatedUser(request, 'rbac017c', 'CUSTOMER', 50_000);
    const csX = await createIsolatedUser(request, 'rbac018cs', 'CS');
    const adm2 = await createIsolatedUser(request, 'rbac018adm2', 'ADMIN');

    // Suspend all three isolated users while their 15m JWTs are still cryptographically valid
    for (const targetId of [custX.userId, csX.userId, adm2.userId]) {
      await expectJsonSuccess<UserAdminDto>(
        await request.patch(`/admin/users/${targetId}`, {
          headers: bearerHeaders(admin1.access_token),
          data: { status: 'SUSPENDED' },
        }),
        200,
      );
    }

    // TC-RBAC-017: Customer X's active JWT is immediately blocked across all protected endpoints
    for (const ep of [
      { method: 'GET', path: '/me' },
      { method: 'GET', path: '/products' },
      { method: 'GET', path: '/me/wallet' },
      { method: 'GET', path: '/orders' },
      {
        method: 'POST',
        path: '/auth/change-password',
        body: { current_password: 'Password123', new_password: 'NewPassword123' },
      },
    ] as const) {
      await expectErrorEnvelope(
        await request.fetch(ep.path, {
          method: ep.method,
          headers: bearerHeaders(custX.accessToken),
          data: 'body' in ep ? ep.body : undefined,
        }),
        403,
        'FORBIDDEN',
      );
    }

    // TC-RBAC-018: CS_X and ADMIN_2 active JWTs are immediately blocked with 403 FORBIDDEN
    for (const path of ['/customers', '/orders']) {
      await expectErrorEnvelope(
        await request.get(path, { headers: bearerHeaders(csX.accessToken) }),
        403,
        'FORBIDDEN',
      );
    }
    for (const path of ['/admin/users', '/admin/audit-logs']) {
      await expectErrorEnvelope(
        await request.get(path, { headers: bearerHeaders(adm2.accessToken) }),
        403,
        'FORBIDDEN',
      );
    }
  });

  test('TC-RBAC-022: Next.js BFF Proxy (:3000/api/backend/*) preserves 401 UNAUTHORIZED, 403 FORBIDDEN, 404 NOT_FOUND envelopes and X-Request-Id verbatim', async ({
    request,
  }) => {
    const custA = await createIsolatedUser(request, 'rbac022a', 'CUSTOMER', 0);
    const custB = await createIsolatedUser(request, 'rbac022b', 'CUSTOMER', 0);
    const seededB = await seedScenario(request, {
      orders: [
        { customer_email: custB.email, items: [{ sku: 'PULSA-REG-50K', qty: 1 }], status: 'DRAFT' },
      ],
    });
    const orderBId = seededB.orders[0]!.id;

    // 1) No session cookie -> 401 UNAUTHORIZED
    await expectErrorEnvelope(
      await request.get(`${TEST_ENV.bffBaseUrl}/api/backend/me`),
      401,
      'UNAUTHORIZED',
    );

    // 2) CUSTOMER cookie accessing /admin/users -> 403 FORBIDDEN
    await expectErrorEnvelope(
      await request.get(`${TEST_ENV.bffBaseUrl}/api/backend/admin/users`, {
        headers: { Cookie: `nusabill_access_token=${custA.accessToken}` },
      }),
      403,
      'FORBIDDEN',
    );

    // 3) CUSTOMER A cookie accessing Customer B's order -> 404 NOT_FOUND
    await expectErrorEnvelope(
      await request.get(`${TEST_ENV.bffBaseUrl}/api/backend/orders/${orderBId}`, {
        headers: { Cookie: `nusabill_access_token=${custA.accessToken}` },
      }),
      404,
      'NOT_FOUND',
    );
  });

  // -------------------------------------------------------------------------
  // 9.2 Admin User Management (ADR-013), CS Directory, Role Promotion, & Audit Logs (Q21-D)
  // -------------------------------------------------------------------------

  test('TC-ADM-001 & TC-ADM-009: GET /customers returns CUSTOMER-only directory and GET /admin/users filters by role/status/q — neither ever leaks password or password_hash', async ({
    request,
  }) => {
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const uniqueTag = `adm001_${crypto.randomUUID().slice(0, 6)}`;

    await seedScenario(request, {
      users: [
        {
          email: `${uniqueTag}.cust@nusabill.test`,
          full_name: `Cust ${uniqueTag}`,
          role: 'CUSTOMER',
          status: 'ACTIVE',
        },
        {
          email: `${uniqueTag}.cs@nusabill.test`,
          full_name: `Staff ${uniqueTag}`,
          role: 'CS',
          status: 'ACTIVE',
        },
      ],
    });

    // TC-ADM-001: CS searches /customers?q=<uniqueTag>&status=ACTIVE -> sees ONLY the CUSTOMER, never the CS!
    const custDir = await expectJsonSuccess<UserListDto>(
      await request.get(`/customers?q=${encodeURIComponent(uniqueTag)}&status=ACTIVE`, {
        headers: bearerHeaders(cs.access_token),
      }),
      200,
    );
    expect(custDir.total).toBe(1);
    expect(custDir.items[0]!['role']).toBe('CUSTOMER');
    expect(custDir.items[0]!['password']).toBeUndefined();
    expect(custDir.items[0]!['password_hash']).toBeUndefined();

    // TC-ADM-009: ADMIN filters /admin/users?role=CS&status=ACTIVE&q=<uniqueTag>
    const adminUsers = await expectJsonSuccess<UserListDto>(
      await request.get(
        `/admin/users?role=CS&status=ACTIVE&q=${encodeURIComponent(uniqueTag)}`,
        { headers: bearerHeaders(admin.access_token) },
      ),
      200,
    );
    expect(adminUsers.total).toBe(1);
    expect(adminUsers.items[0]!['role']).toBe('CS');
    for (const u of adminUsers.items) {
      expect(u['password']).toBeUndefined();
      expect(u['password_hash']).toBeUndefined();
    }
  });

  test('TC-ADM-002, TC-ADM-003, TC-ADM-004, TC-ADM-006 & TC-ADM-008: Admin Anti-Self-Lockout (ADR-013) blocks self-demotion & self-suspension (403), allows managing peer ADMIN_2, suppresses no-op audit spam, and validates PATCH payloads', async ({
    request,
  }) => {
    const admin1 = await createIsolatedUser(request, 'adm002a1', 'ADMIN');
    const admin2 = await createIsolatedUser(request, 'adm002a2', 'ADMIN');
    const cust = await createIsolatedUser(request, 'adm006c', 'CUSTOMER');

    // TC-ADM-002: Admin cannot downgrade their own role to CS or CUSTOMER -> 403 FORBIDDEN
    for (const lowerRole of ['CS', 'CUSTOMER'] as const) {
      await expectErrorEnvelope(
        await request.patch(`/admin/users/${admin1.userId}`, {
          headers: bearerHeaders(admin1.accessToken),
          data: { role: lowerRole },
        }),
        403,
        'FORBIDDEN',
      );
    }

    // TC-ADM-003: Admin cannot suspend their own account -> 403 FORBIDDEN
    await expectErrorEnvelope(
      await request.patch(`/admin/users/${admin1.userId}`, {
        headers: bearerHeaders(admin1.accessToken),
        data: { status: 'SUSPENDED' },
      }),
      403,
      'FORBIDDEN',
    );

    // TC-ADM-004: ADMIN_1 CAN manage peer ADMIN_2 -> 200 OK + AuditLog(USER_UPDATE)
    const updatedAdm2 = await expectJsonSuccess<UserAdminDto>(
      await request.patch(`/admin/users/${admin2.userId}`, {
        headers: bearerHeaders(admin1.accessToken),
        data: { status: 'SUSPENDED' },
      }),
      200,
    );
    expect(updatedAdm2.status).toBe('SUSPENDED');

    const adm2Audits = await expectJsonSuccess<AuditLogListDto>(
      await request.get(
        `/admin/audit-logs?action=USER_UPDATE&entity_id=${admin2.userId}`,
        { headers: bearerHeaders(admin1.accessToken) },
      ),
      200,
    );
    expect(adm2Audits.total).toBe(1);

    // TC-ADM-006: No-Op PATCH with identical role & status does NOT write spurious USER_UPDATE audit log
    const beforeAuditCount = (
      await expectJsonSuccess<AuditLogListDto>(
        await request.get(`/admin/audit-logs?action=USER_UPDATE&entity_id=${cust.userId}`, {
          headers: bearerHeaders(admin1.accessToken),
        }),
        200,
      )
    ).total;

    await expectJsonSuccess<UserAdminDto>(
      await request.patch(`/admin/users/${cust.userId}`, {
        headers: bearerHeaders(admin1.accessToken),
        data: { role: 'CUSTOMER', status: 'ACTIVE' },
      }),
      200,
    );

    const afterAuditCount = (
      await expectJsonSuccess<AuditLogListDto>(
        await request.get(`/admin/audit-logs?action=USER_UPDATE&entity_id=${cust.userId}`, {
          headers: bearerHeaders(admin1.accessToken),
        }),
        200,
      )
    ).total;
    expect(afterAuditCount).toBe(beforeAuditCount);

    // TC-ADM-008: Empty body {}, invalid enum, and unknown UUID
    await expectErrorEnvelope(
      await request.patch(`/admin/users/${cust.userId}`, {
        headers: bearerHeaders(admin1.accessToken),
        data: {},
      }),
      422,
      'VALIDATION_ERROR',
    );
    await expectErrorEnvelope(
      await request.patch(`/admin/users/${cust.userId}`, {
        headers: bearerHeaders(admin1.accessToken),
        data: { role: 'SUPERUSER' },
      }),
      422,
      'VALIDATION_ERROR',
    );
    await expectErrorEnvelope(
      await request.patch(`/admin/users/${crypto.randomUUID()}`, {
        headers: bearerHeaders(admin1.accessToken),
        data: { status: 'SUSPENDED' },
      }),
      404,
      'NOT_FOUND',
    );
  });

  test('TC-ADM-005 & TC-ADM-007: Re-activating SUSPENDED -> ACTIVE resets brute-force 423 lockout (IMP-04), and dynamic role promotion/demotion (CUSTOMER <-> CS) updates wallet access & auto-initializes wallet', async ({
    request,
  }) => {
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const lockedCust = await createIsolatedUser(request, 'adm005lock', 'CUSTOMER', 0);

    // Lock lockedCust via 5 wrong login attempts -> 423 AUTH_LOCKED
    for (let i = 1; i <= 4; i += 1) {
      await expectErrorEnvelope(
        await request.post('/auth/login', {
          data: { email: lockedCust.email, password: 'WrongPassword99' },
        }),
        401,
        'AUTH_INVALID_CREDENTIALS',
      );
    }
    await expectErrorEnvelope(
      await request.post('/auth/login', {
        data: { email: lockedCust.email, password: 'WrongPassword99' },
      }),
      423,
      'AUTH_LOCKED',
    );

    // Suspend then re-activate -> clears failed_login_count & locked_until (IMP-04)
    await expectJsonSuccess<UserAdminDto>(
      await request.patch(`/admin/users/${lockedCust.userId}`, {
        headers: bearerHeaders(admin.access_token),
        data: { status: 'SUSPENDED' },
      }),
      200,
    );
    const reactivated = await expectJsonSuccess<UserAdminDto>(
      await request.patch(`/admin/users/${lockedCust.userId}`, {
        headers: bearerHeaders(admin.access_token),
        data: { status: 'ACTIVE' },
      }),
      200,
    );
    expect(reactivated.failed_login_count).toBe(0);
    expect(reactivated.locked_until).toBeNull();

    // User immediately logs in without waiting 15 minutes!
    await loginUser(request, lockedCust.email);

    // TC-ADM-007: Dynamic Role Promotion (CUSTOMER -> CS) & Demotion (CS -> CUSTOMER)
    const userP = await createIsolatedUser(request, 'adm007p', 'CUSTOMER', 50_000);
    const userS = await createIsolatedUser(request, 'adm007s', 'CS');

    await expectJsonSuccess<UserAdminDto>(
      await request.patch(`/admin/users/${userP.userId}`, {
        headers: bearerHeaders(admin.access_token),
        data: { role: 'CS' },
      }),
      200,
    );
    await expectJsonSuccess<UserAdminDto>(
      await request.patch(`/admin/users/${userS.userId}`, {
        headers: bearerHeaders(admin.access_token),
        data: { role: 'CUSTOMER' },
      }),
      200,
    );

    // User P (now CS): blocked 403 on /me/wallet, allowed 200 on /customers
    await expectErrorEnvelope(
      await request.get('/me/wallet', { headers: bearerHeaders(userP.accessToken) }),
      403,
      'FORBIDDEN',
    );
    expect(
      (await request.get('/customers', { headers: bearerHeaders(userP.accessToken) })).status(),
    ).toBe(200);

    // User S (now CUSTOMER): auto-provisioned zero-balance wallet -> 200 OK on /me/wallet!
    const sWallet = await expectJsonSuccess<{ balance: number }>(
      await request.get('/me/wallet', { headers: bearerHeaders(userS.accessToken) }),
      200,
    );
    expect(sWallet.balance).toBe(0);

    await assertInvariantsOk(request);
  });

  test('TC-ADM-010, TC-ADM-011 & TC-ADM-012: GET /admin/audit-logs full filter combinatorics, pagination BVA (0/1/100/101), inverted date 422, and Forensic Redaction Proof (0 leaked secrets/hashes/tokens)', async ({
    request,
  }) => {
    const admin = await createIsolatedUser(request, 'adm010', 'ADMIN');
    const target = await createIsolatedUser(request, 'adm010t', 'CUSTOMER', 0);

    await expectJsonSuccess<UserAdminDto>(
      await request.patch(`/admin/users/${target.userId}`, {
        headers: bearerHeaders(admin.accessToken),
        data: { status: 'SUSPENDED' },
      }),
      200,
    );

    // TC-ADM-010: Combined filters actor_id + action + entity_type + entity_id + date_from..date_to
    const filtered = await expectJsonSuccess<AuditLogListDto>(
      await request.get(
        `/admin/audit-logs?actor_id=${admin.userId}&action=USER_UPDATE&entity_type=USER&entity_id=${target.userId}&date_from=2020-01-01T00:00:00Z&date_to=2035-12-31T23:59:59Z`,
        { headers: bearerHeaders(admin.accessToken) },
      ),
      200,
    );
    expect(filtered.total).toBe(1);
    expect(filtered.items[0]!.actor_id).toBe(admin.userId);
    expect(filtered.items[0]!.entity_id).toBe(target.userId);

    // Inverted date_from > date_to -> 422 VALIDATION_ERROR
    await expectErrorEnvelope(
      await request.get(
        '/admin/audit-logs?date_from=2027-01-01T00:00:00Z&date_to=2026-01-01T00:00:00Z',
        { headers: bearerHeaders(admin.accessToken) },
      ),
      422,
      'VALIDATION_ERROR',
    );

    // TC-ADM-012: Pagination BVA (page=0 -> 422, page_size=101 -> 422, page_size=1 -> 200, page_size=100 -> 200)
    await expectErrorEnvelope(
      await request.get('/admin/audit-logs?page=0', {
        headers: bearerHeaders(admin.accessToken),
      }),
      422,
      'VALIDATION_ERROR',
    );
    await expectErrorEnvelope(
      await request.get('/admin/audit-logs?page_size=101', {
        headers: bearerHeaders(admin.accessToken),
      }),
      422,
      'VALIDATION_ERROR',
    );
    const pSize1 = await expectJsonSuccess<AuditLogListDto>(
      await request.get('/admin/audit-logs?page_size=1', {
        headers: bearerHeaders(admin.accessToken),
      }),
      200,
    );
    expect(pSize1.items).toHaveLength(1);

    // TC-ADM-011: Forensic Redaction Check across up to 100 audit log entries
    const batch100 = await expectJsonSuccess<AuditLogListDto>(
      await request.get('/admin/audit-logs?page_size=100', {
        headers: bearerHeaders(admin.accessToken),
      }),
      200,
    );
    expect(batch100.items.length).toBeGreaterThan(0);

    const serializedAuditJson = JSON.stringify(batch100.items);
    expect(serializedAuditJson).not.toContain('password_hash');
    expect(serializedAuditJson).not.toContain('"$argon2');
    expect(serializedAuditJson).not.toContain('access_token');
    expect(serializedAuditJson).not.toContain('refresh_token');
    expect(serializedAuditJson).not.toContain(TEST_ENV.defaultPassword);
  });
});
