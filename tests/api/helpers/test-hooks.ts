import { APIRequestContext, expect } from '@playwright/test';
import { expectJsonSuccess } from './api-client';
import { TEST_ENV } from './env';

export type OrderStatusLiteral =
  | 'DRAFT'
  | 'PENDING_PAYMENT'
  | 'PAID'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'REFUND_REQUESTED'
  | 'REFUNDED'
  | 'REFUND_REJECTED';

export type FakePaymentMode = 'success' | 'fail' | 'timeout' | 'delayed-callback';

export type BugFlagName =
  | 'BUG_DOUBLE_CHARGE'
  | 'BUG_NEGATIVE_BALANCE'
  | 'BUG_PROMO_EXPIRED_OK'
  | 'BUG_IDOR_ORDER'
  | 'BUG_CS_REFUND_LIMIT'
  | 'BUG_WRONG_ROUNDING'
  | 'BUG_SLOW_CATALOG'
  | 'BUG_STATE_SKIP';

export interface ResetResponse {
  message: string;
  clock_offset_seconds: number;
  payment_mode: FakePaymentMode;
  users: {
    admin_id: string;
    admin_email: string;
    cs_id: string;
    cs_email: string;
    customer_id: string;
    customer_email: string;
    default_password: string;
  };
  seeded_products: number;
  seeded_promos: number;
  evaluated_at: string;
}

export interface SeedUserInput {
  key?: string;
  email?: string;
  password?: string;
  full_name?: string;
  role?: 'CUSTOMER' | 'CS' | 'ADMIN';
  status?: 'ACTIVE' | 'SUSPENDED';
  initial_balance?: number;
}

export interface SeedPromoInput {
  key?: string;
  code: string;
  discount_type: 'PERCENT' | 'FIXED';
  value: number;
  max_discount?: number | null;
  min_spend?: number;
  quota?: number;
  used?: number;
  valid_from?: string;
  valid_to?: string;
  active?: boolean;
}

export interface SeedOrderInput {
  customer_key?: string;
  customer_email?: string;
  customer_id?: string;
  items: Array<{ sku?: string; product_id?: string; qty: number }>;
  status?: OrderStatusLiteral;
  promo_key?: string;
  promo_code?: string;
  promo_id?: string;
  paid_age_seconds?: number;
  refund_reason?: string;
  decision_reason?: string | null;
}

export interface SeedRequest {
  users?: SeedUserInput[];
  promos?: SeedPromoInput[];
  orders?: SeedOrderInput[];
}

export interface SeedResponse {
  users: Array<{
    key: string | null;
    id: string;
    email: string;
    role: 'CUSTOMER' | 'CS' | 'ADMIN';
    status: 'ACTIVE' | 'SUSPENDED';
    wallet_id: string | null;
    wallet_balance: number | null;
  }>;
  promos: Array<{
    key: string | null;
    id: string;
    code: string;
    discount_type: 'PERCENT' | 'FIXED';
    value: number;
    quota: number;
    used: number;
    active: boolean;
  }>;
  orders: Array<{
    id: string;
    user_id: string;
    status: OrderStatusLiteral;
    subtotal: number;
    discount: number;
    total: number;
    invoice_id: string | null;
    invoice_number: string | null;
    refund_id: string | null;
  }>;
}

export interface InvariantsResponse {
  ok: boolean;
  checked_wallets: number;
  violations: Array<Record<string, unknown>>;
}

export interface BugFlagsResponse {
  flags: Record<BugFlagName, boolean>;
  active_flags: BugFlagName[];
  env_defaults: Record<BugFlagName, boolean>;
  runtime_overrides: Partial<Record<BugFlagName, boolean>>;
}

export function testSecretHeaders(): Record<string, string> {
  return {
    'X-Test-Secret': TEST_ENV.testSecret,
  };
}

export async function resetDatabase(ctx: APIRequestContext): Promise<ResetResponse> {
  const res = await ctx.post('/test/reset', {
    headers: testSecretHeaders(),
  });
  return expectJsonSuccess<ResetResponse>(res, 200);
}

export async function seedScenario(
  ctx: APIRequestContext,
  payload: SeedRequest,
): Promise<SeedResponse> {
  const res = await ctx.post('/test/seed', {
    headers: testSecretHeaders(),
    data: payload,
  });
  return expectJsonSuccess<SeedResponse>(res, 200);
}

export async function setClockOffset(
  ctx: APIRequestContext,
  offsetSeconds: number,
): Promise<{ offset_seconds: number; current_utc: string }> {
  const res = await ctx.post('/test/clock', {
    headers: testSecretHeaders(),
    data: { offset_seconds: offsetSeconds },
  });
  return expectJsonSuccess<{ offset_seconds: number; current_utc: string }>(res, 200);
}

export async function advanceClock(
  ctx: APIRequestContext,
  advanceSeconds: number,
): Promise<{ offset_seconds: number; current_utc: string }> {
  const res = await ctx.post('/test/clock', {
    headers: testSecretHeaders(),
    data: { advance_seconds: advanceSeconds },
  });
  return expectJsonSuccess<{ offset_seconds: number; current_utc: string }>(res, 200);
}

export async function runOrderExpiry(
  ctx: APIRequestContext,
): Promise<{ expired_count: number; expired_order_ids: string[]; evaluated_at: string }> {
  const res = await ctx.post('/test/run-expiry', {
    headers: testSecretHeaders(),
  });
  return expectJsonSuccess<{
    expired_count: number;
    expired_order_ids: string[];
    evaluated_at: string;
  }>(res, 200);
}

export async function setPaymentMode(
  ctx: APIRequestContext,
  mode: FakePaymentMode,
): Promise<{ mode: FakePaymentMode }> {
  const res = await ctx.post('/test/payment-mode', {
    headers: testSecretHeaders(),
    data: { mode },
  });
  return expectJsonSuccess<{ mode: FakePaymentMode }>(res, 200);
}

export async function getInvariants(ctx: APIRequestContext): Promise<InvariantsResponse> {
  const res = await ctx.get('/test/invariants', {
    headers: testSecretHeaders(),
  });
  return expectJsonSuccess<InvariantsResponse>(res, 200);
}

export async function assertInvariantsOk(ctx: APIRequestContext): Promise<InvariantsResponse> {
  const inv = await getInvariants(ctx);
  expect(
    inv.ok,
    `Financial invariant violation detected: ${JSON.stringify(inv.violations)}`,
  ).toBe(true);
  expect(inv.violations).toEqual([]);
  return inv;
}

export async function getBugFlags(ctx: APIRequestContext): Promise<BugFlagsResponse> {
  const res = await ctx.get('/test/bugs', {
    headers: testSecretHeaders(),
  });
  return expectJsonSuccess<BugFlagsResponse>(res, 200);
}

export async function setBugFlags(
  ctx: APIRequestContext,
  flags: Partial<Record<BugFlagName, boolean>>,
): Promise<BugFlagsResponse> {
  const res = await ctx.post('/test/bugs', {
    headers: testSecretHeaders(),
    data: { flags },
  });
  return expectJsonSuccess<BugFlagsResponse>(res, 200);
}

export async function resetBugFlags(ctx: APIRequestContext): Promise<BugFlagsResponse> {
  const res = await ctx.post('/test/bugs', {
    headers: testSecretHeaders(),
    data: { reset: true },
  });
  return expectJsonSuccess<BugFlagsResponse>(res, 200);
}
