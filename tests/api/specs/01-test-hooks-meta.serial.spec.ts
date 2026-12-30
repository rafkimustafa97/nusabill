import { expect, test } from '@playwright/test';
import { expectErrorEnvelope } from '../helpers/api-client';
import {
  assertInvariantsOk,
  getBugFlags,
  OrderStatusLiteral,
  resetBugFlags,
  resetDatabase,
  seedScenario,
  setBugFlags,
  setClockOffset,
  setPaymentMode,
  testSecretHeaders,
} from '../helpers/test-hooks';

const ALL_10_ORDER_STATUSES: OrderStatusLiteral[] = [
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

test.describe('Module 11.1 — Deterministic Test Hooks & BugRegistry Contract (Q22-D Serial)', () => {
  test.afterEach(async ({ request }) => {
    await setClockOffset(request, 0);
    await setPaymentMode(request, 'success');
    await resetBugFlags(request);
  });

  test('TC-META-001: /test/reset is idempotent and /test/seed atomically creates all 10 OrderStatus states preserving invariants', async ({
    request,
  }) => {
    const r1 = await resetDatabase(request);
    const r2 = await resetDatabase(request);

    expect(r1.clock_offset_seconds).toBe(0);
    expect(r1.payment_mode).toBe('success');
    expect(r1.seeded_products).toBe(30);
    expect(r1.seeded_promos).toBe(5);
    expect(r2.seeded_products).toBe(30);
    expect(r2.seeded_promos).toBe(5);
    expect(r2.users.customer_email).toBe('customer@nusabill.test');

    const seeded = await seedScenario(request, {
      users: [
        {
          key: 'meta_cust',
          role: 'CUSTOMER',
          initial_balance: 500_000,
        },
      ],
      orders: ALL_10_ORDER_STATUSES.map((status) => ({
        customer_key: 'meta_cust',
        items: [{ sku: 'PULSA-REG-25K', qty: 1 }],
        status,
        refund_reason: status.startsWith('REFUND')
          ? `Seed refund for ${status}`
          : undefined,
        decision_reason:
          status === 'REFUND_REJECTED' ? 'Seed rejection reason' : undefined,
      })),
    });

    expect(seeded.orders).toHaveLength(10);
    const createdStatuses = seeded.orders.map((o) => o.status);
    expect(createdStatuses).toEqual(ALL_10_ORDER_STATUSES);

    // Every PAID / post-payment order must carry an NB-YYYYMM-XXXXXX invoice
    const postPaidStatuses = new Set<OrderStatusLiteral>([
      'PAID',
      'PROCESSING',
      'COMPLETED',
      'REFUND_REQUESTED',
      'REFUNDED',
      'REFUND_REJECTED',
    ]);
    for (const ord of seeded.orders) {
      if (postPaidStatuses.has(ord.status)) {
        expect(ord.invoice_number).toMatch(/^NB-\d{6}-\d{6}$/);
      } else {
        expect(ord.invoice_number).toBeNull();
      }
    }

    await assertInvariantsOk(request);
  });

  test('TC-META-002: /test/clock and /test/payment-mode reject ambiguous/invalid payloads (422) and apply valid states', async ({
    request,
  }) => {
    const emptyClock = await request.post('/test/clock', {
      headers: testSecretHeaders(),
      data: {},
    });
    await expectErrorEnvelope(emptyClock, 422, 'VALIDATION_ERROR');

    const bothClock = await request.post('/test/clock', {
      headers: testSecretHeaders(),
      data: { offset_seconds: 10, advance_seconds: 10 },
    });
    await expectErrorEnvelope(bothClock, 422, 'VALIDATION_ERROR');

    const badMode = await request.post('/test/payment-mode', {
      headers: testSecretHeaders(),
      data: { mode: 'invalid-mode' },
    });
    await expectErrorEnvelope(badMode, 422, 'VALIDATION_ERROR');

    const clockSet = await setClockOffset(request, 120);
    expect(clockSet.offset_seconds).toBe(120);

    const modeSet = await setPaymentMode(request, 'delayed-callback');
    expect(modeSet.mode).toBe('delayed-callback');
  });

  test('TC-META-003: /test/bugs runtime overrides toggle cleanly and /test/reset clears runtime overrides back to env defaults', async ({
    request,
  }) => {
    const initial = await getBugFlags(request);
    expect(initial.active_flags).toEqual([]);

    const toggled = await setBugFlags(request, {
      BUG_WRONG_ROUNDING: true,
      BUG_STATE_SKIP: true,
    });
    expect(toggled.flags.BUG_WRONG_ROUNDING).toBe(true);
    expect(toggled.flags.BUG_STATE_SKIP).toBe(true);
    expect(toggled.active_flags.sort()).toEqual([
      'BUG_STATE_SKIP',
      'BUG_WRONG_ROUNDING',
    ]);

    await resetDatabase(request);

    const afterReset = await getBugFlags(request);
    expect(afterReset.runtime_overrides).toEqual({});
    expect(afterReset.flags).toEqual(afterReset.env_defaults);
    expect(afterReset.active_flags).toEqual([]);
  });
});
