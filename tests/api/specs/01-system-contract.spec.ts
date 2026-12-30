import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  bearerHeaders,
  expectErrorEnvelope,
  expectJsonSuccess,
  expectValidRequestId,
  loginUser,
} from '../helpers/api-client';
import { TEST_ENV } from '../helpers/env';
import { seedScenario } from '../helpers/test-hooks';

const EXPECTED_49_PATHS = [
  '/health',
  '/version',
  '/auth/register',
  '/auth/login',
  '/auth/refresh',
  '/auth/logout',
  '/auth/change-password',
  '/me',
  '/products',
  '/products/{product_id}',
  '/admin/products',
  '/admin/products/{product_id}',
  '/admin/promos',
  '/admin/promos/{promo_id}',
  '/me/wallet',
  '/me/ledger',
  '/wallet/topup',
  '/orders',
  '/orders/{order_id}',
  '/orders/{order_id}/submit',
  '/orders/{order_id}/apply-promo',
  '/orders/{order_id}/promo',
  '/orders/{order_id}/pay',
  '/orders/{order_id}/cancel',
  '/orders/{order_id}/status',
  '/payments/callback',
  '/orders/{order_id}/invoice',
  '/orders/{order_id}/refund',
  '/refunds',
  '/refunds/{refund_id}',
  '/refunds/{refund_id}/approve',
  '/refunds/{refund_id}/reject',
  '/admin/users',
  '/admin/users/{user_id}',
  '/admin/audit-logs',
  '/customers',
  '/test/reset',
  '/test/seed',
  '/test/clock',
  '/test/run-expiry',
  '/test/payment-mode',
  '/test/invariants',
  '/test/bugs',
] as const;

test.describe('Module 1 — System Observability, X-Request-Id & Error Envelope Contract (Q01-D)', () => {
  test('TC-SYS-001: GET /health returns 200 ok with database ok and X-Request-Id', async ({
    request,
  }) => {
    const res = await request.get('/health');
    const body = await expectJsonSuccess<{ status: string; database: string }>(res, 200);
    expect(body).toEqual({ status: 'ok', database: 'ok' });
  });

  test('TC-SYS-003: GET /version returns non-empty git_sha and environment', async ({
    request,
  }) => {
    const res = await request.get('/version');
    const body = await expectJsonSuccess<{ git_sha: string; environment: string }>(res, 200);
    expect(body.git_sha.trim().length).toBeGreaterThan(0);
    expect(body.environment.trim().length).toBeGreaterThan(0);
  });

  test('TC-SYS-004: X-Request-Id BVA valid (Min=1 char, nominal, Max=64 chars) is echoed verbatim', async ({
    request,
  }) => {
    const validIds = [
      'A',
      'req-test_01:abc.99',
      'R'.repeat(64),
    ];

    for (const reqId of validIds) {
      const res = await request.get('/version', {
        headers: { 'X-Request-Id': reqId },
      });
      expect(res.status()).toBe(200);
      expect(res.headers()['x-request-id']).toBe(reqId);
    }
  });

  test('TC-SYS-005: X-Request-Id invalid (empty, Max+1=65 chars, unsafe characters) is regenerated as UUID v4', async ({
    request,
  }) => {
    const uuidV4Re =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const invalidIds = [
      '',
      'R'.repeat(65),
      'bad id with spaces',
      'xss<script>alert(1)</script>',
    ];

    for (const badId of invalidIds) {
      const res = await request.get('/version', {
        headers: { 'X-Request-Id': badId },
      });
      expect(res.status()).toBe(200);
      const returnedId = expectValidRequestId(res);
      expect(returnedId).not.toBe(badId);
      expect(returnedId).toMatch(uuidV4Re);
    }
  });

  test('TC-SYS-006: Uniform error envelope {code, message, details} across HTTP 401, 403, 404, 405', async ({
    request,
  }) => {
    // 401 UNAUTHORIZED
    const res401 = await request.get('/me');
    await expectErrorEnvelope(res401, 401, 'UNAUTHORIZED');

    // 403 FORBIDDEN (CS calling CUSTOMER-only wallet endpoint)
    const csTokens = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const res403 = await request.get('/me/wallet', {
      headers: bearerHeaders(csTokens.access_token),
    });
    await expectErrorEnvelope(res403, 403, 'FORBIDDEN');

    // 404 NOT_FOUND (unregistered route)
    const res404 = await request.get('/non-existent-route-xyz');
    await expectErrorEnvelope(res404, 404, 'NOT_FOUND');

    // 405 METHOD_NOT_ALLOWED (DELETE on GET-only /me)
    const res405 = await request.delete('/me');
    await expectErrorEnvelope(res405, 405, 'METHOD_NOT_ALLOWED');
  });

  test('TC-SYS-007: Uniform error envelope {code, message, details} across HTTP 409, 422, 423', async ({
    request,
  }) => {
    // 409 CONFLICT (registering existing baseline customer email)
    const res409 = await request.post('/auth/register', {
      data: {
        email: TEST_ENV.baselineEmails.customer,
        password: 'Password123',
        full_name: 'Duplicate Customer',
      },
    });
    await expectErrorEnvelope(res409, 409, 'CONFLICT');

    // 422 VALIDATION_ERROR (structured details.errors with loc/msg/type)
    const res422 = await request.post('/auth/login', {
      data: {},
    });
    const env422 = await expectErrorEnvelope(res422, 422, 'VALIDATION_ERROR');
    expect(Array.isArray(env422.details['errors'])).toBe(true);
    const firstErr = (env422.details['errors'] as Array<Record<string, unknown>>)[0];
    expect(firstErr).toBeDefined();
    expect(Array.isArray(firstErr!['loc'])).toBe(true);
    expect(typeof firstErr!['msg']).toBe('string');
    expect(typeof firstErr!['type']).toBe('string');

    // 423 AUTH_LOCKED (isolated user locked after 5 failed attempts, details.locked_until present)
    const lockEmail = `sys007.lock.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    await seedScenario(request, {
      users: [{ email: lockEmail, role: 'CUSTOMER' }],
    });
    for (let attempt = 1; attempt <= 4; attempt++) {
      const r = await request.post('/auth/login', {
        data: { email: lockEmail, password: 'WrongPassword99' },
      });
      await expectErrorEnvelope(r, 401, 'AUTH_INVALID_CREDENTIALS');
    }
    const res423 = await request.post('/auth/login', {
      data: { email: lockEmail, password: 'WrongPassword99' },
    });
    const env423 = await expectErrorEnvelope(res423, 423, 'AUTH_LOCKED');
    expect(typeof env423.details['locked_until']).toBe('string');
  });

  test('TC-SYS-013: OpenAPI 3.1 specification exposes all 43 distinct paths and 49 HTTP operations', async ({
    request,
  }) => {
    const res = await request.get('/openapi.json');
    expect(res.status()).toBe(200);
    const spec = (await res.json()) as {
      openapi: string;
      paths: Record<string, Record<string, unknown>>;
    };

    expect(spec.openapi).toMatch(/^3\./);
    const registeredPaths = Object.keys(spec.paths);
    for (const expectedPath of EXPECTED_49_PATHS) {
      expect(
        registeredPaths,
        `Missing expected path in /openapi.json: ${expectedPath}`,
      ).toContain(expectedPath);
    }

    const httpVerbs = new Set(['get', 'post', 'put', 'patch', 'delete']);
    let operationCount = 0;
    for (const pathItem of Object.values(spec.paths)) {
      for (const key of Object.keys(pathItem)) {
        if (httpVerbs.has(key.toLowerCase())) {
          operationCount++;
        }
      }
    }
    expect(operationCount).toBe(49);
  });

  test('TC-SYS-014 (LSN-010 Regression): NUL (0x00) bytes in JSON body and query string are rejected with 422 VALIDATION_ERROR instead of 500', async ({
    request,
  }) => {
    const loginNulRes = await request.post('/auth/login', {
      data: {
        email: 'bad\u0000email@nusabill.test',
        password: 'Password123',
      },
    });
    await expectErrorEnvelope(loginNulRes, 422, 'VALIDATION_ERROR');

    const queryNulRes = await request.get('/products?q=pulsa%00reg');
    await expectErrorEnvelope(queryNulRes, 422, 'VALIDATION_ERROR');
  });
});
