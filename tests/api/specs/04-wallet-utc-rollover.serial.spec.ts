import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  bearerHeaders,
  expectErrorEnvelope,
  expectJsonSuccess,
  loginUser,
} from '../helpers/api-client';
import {
  advanceClock,
  assertInvariantsOk,
  seedScenario,
  setClockOffset,
} from '../helpers/test-hooks';

interface TopupResponseDto {
  attempt_id: string;
  status: 'PAID';
  amount: number;
  fee: number;
  wallet_balance: number;
  ledger_entry_id: string;
  paid_at: string;
}

test.describe('Module 4 (Serial Clock) — UTC Calendar-Day Top-Up Quota Rollover (Q06-D)', () => {
  test.afterEach(async ({ request }) => {
    await setClockOffset(request, 0);
  });

  test('TC-WLT-009: Daily Rp20,000,000 top-up cap resets across UTC midnight (23:59:55Z -> 00:00:05Z), proving UTC calendar-day semantics rather than rolling 24h', async ({
    request,
  }) => {
    const email = `wlt009.utc.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    await seedScenario(request, {
      users: [{ key: 'u_utc', email, role: 'CUSTOMER', status: 'ACTIVE', initial_balance: 0 }],
    });

    // Compute positive offset from real system UTC time to 23:59:55Z of the next upcoming UTC midnight
    // (always >= 60s ahead so we never land slightly past midnight due to request latency)
    const realNowMs = Date.now();
    const realNow = new Date(realNowMs);
    let target235955Ms = Date.UTC(
      realNow.getUTCFullYear(),
      realNow.getUTCMonth(),
      realNow.getUTCDate(),
      23,
      59,
      55,
    );
    if (target235955Ms - realNowMs < 60_000) {
      target235955Ms += 86_400_000;
    }
    const offsetTo235955 = Math.floor((target235955Ms - realNowMs) / 1000);

    // IMPORTANT: Set virtual clock BEFORE loginUser so the 15-minute JWT exp is issued at 23:59:55Z
    const clockBefore = await setClockOffset(request, offsetTo235955);
    const beforeDateUtc = clockBefore.current_utc.slice(0, 10);
    expect(clockBefore.current_utc).toContain('T23:59:');

    const tokens = await loginUser(request, email);

    // Exhaust Day-1 UTC quota (10M + 10M = 20M) right before UTC midnight
    await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(tokens.access_token),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    const day1Second = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(tokens.access_token),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    expect(day1Second.wallet_balance).toBe(20_000_000);

    // Confirm Day-1 UTC quota is full at ~23:59:56Z
    const blockedSameDay = await request.post('/wallet/topup', {
      headers: bearerHeaders(tokens.access_token),
      data: { amount: 10_000 },
    });
    await expectErrorEnvelope(blockedSameDay, 422, 'PAYMENT_AMOUNT_OUT_OF_RANGE');

    // Advance virtual clock by +10 seconds across 00:00:00Z into Day-2 UTC (~00:00:06Z)
    const clockAfter = await advanceClock(request, 10);
    const afterDateUtc = clockAfter.current_utc.slice(0, 10);
    expect(afterDateUtc).not.toBe(beforeDateUtc);
    expect(clockAfter.current_utc).toContain('T00:00:');

    // Just 10 seconds after the previous 20M top-ups, a fresh Rp10,000,000 top-up immediately succeeds!
    const day2First = await expectJsonSuccess<TopupResponseDto>(
      await request.post('/wallet/topup', {
        headers: bearerHeaders(tokens.access_token),
        data: { amount: 10_000_000 },
      }),
      200,
    );
    expect(day2First.wallet_balance).toBe(30_000_000);

    await assertInvariantsOk(request);
  });
});
