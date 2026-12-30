import crypto from 'node:crypto';
import { APIRequestContext, APIResponse, expect } from '@playwright/test';
import { TEST_ENV } from './env';

export interface ErrorEnvelope {
  code: string;
  message: string;
  details: Record<string, unknown>;
}

export interface TokenPairResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
}

const VALID_REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

/**
 * Assert that a response carries a valid `X-Request-Id` header (`FR-003`).
 */
export function expectValidRequestId(response: APIResponse): string {
  const headers = response.headers();
  const requestId = headers['x-request-id'];
  expect(
    requestId,
    `Expected X-Request-Id header on HTTP ${response.status()} (${response.url()})`,
  ).toBeDefined();
  expect(requestId).toMatch(VALID_REQUEST_ID_RE);
  return requestId!;
}

/**
 * Strictly validate NusaBill's canonical `{code, message, details}` error contract (`SPEC.md` §7 / `Q01-D`):
 * - Exact HTTP status code
 * - Valid `X-Request-Id` header
 * - Exact top-level keys `code`, `message`, `details` (no raw FastAPI `detail` or leaked Python tracebacks)
 */
export async function expectErrorEnvelope(
  response: APIResponse,
  expectedStatus: number,
  expectedCode: string,
): Promise<ErrorEnvelope> {
  expect(
    response.status(),
    `Expected HTTP ${expectedStatus} (${expectedCode}) from ${response.url()}, got ${response.status()}: ${await response.text()}`,
  ).toBe(expectedStatus);

  expectValidRequestId(response);

  const rawBody: unknown = await response.json();
  expect(rawBody).not.toBeNull();
  expect(typeof rawBody).toBe('object');
  expect(Array.isArray(rawBody)).toBe(false);

  const obj = rawBody as Record<string, unknown>;
  expect(Object.keys(obj).sort()).toEqual(['code', 'details', 'message']);
  expect(obj['detail']).toBeUndefined();

  expect(typeof obj['code']).toBe('string');
  expect(obj['code']).toBe(expectedCode);

  expect(typeof obj['message']).toBe('string');
  expect((obj['message'] as string).trim().length).toBeGreaterThan(0);
  expect(obj['message'] as string).not.toContain('Traceback (most recent call last)');

  expect(obj['details']).not.toBeNull();
  expect(typeof obj['details']).toBe('object');
  expect(Array.isArray(obj['details'])).toBe(false);

  return obj as unknown as ErrorEnvelope;
}

/**
 * Assert HTTP status on a successful JSON response and verify `X-Request-Id`.
 */
export async function expectJsonSuccess<T>(
  response: APIResponse,
  expectedStatus = 200,
): Promise<T> {
  expect(
    response.status(),
    `Expected HTTP ${expectedStatus} from ${response.url()}, got ${response.status()}: ${await response.text()}`,
  ).toBe(expectedStatus);
  expectValidRequestId(response);
  return (await response.json()) as T;
}

/**
 * Authenticate via `POST /auth/login` and return `{access_token, refresh_token}` (`FR-005`).
 */
export async function loginUser(
  ctx: APIRequestContext,
  email: string,
  password: string = TEST_ENV.defaultPassword,
): Promise<TokenPairResponse> {
  const res = await ctx.post('/auth/login', {
    data: { email, password },
  });
  return expectJsonSuccess<TokenPairResponse>(res, 200);
}

/**
 * Build standard `Authorization: Bearer <token>` headers, optionally merged with extra headers.
 */
export function bearerHeaders(
  accessToken: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    ...extra,
  };
}

/**
 * Compute hex HMAC-SHA256 signature for `POST /payments/callback` over exact raw UTF-8 bytes (`BR-13`).
 */
export function signWebhookRawBody(
  rawBody: string | Buffer,
  secret: string = TEST_ENV.webhookSecret,
): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}
