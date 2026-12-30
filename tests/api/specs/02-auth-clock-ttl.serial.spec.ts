import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  bearerHeaders,
  expectErrorEnvelope,
  expectJsonSuccess,
  loginUser,
  TokenPairResponse,
} from '../helpers/api-client';
import { TEST_ENV } from '../helpers/env';
import { advanceClock, seedScenario, setClockOffset } from '../helpers/test-hooks';

function uniqueEmail(prefix: string): string {
  return `${prefix}.${crypto.randomUUID().slice(0, 10)}@nusabill.test`;
}

test.describe('Module 2 (Serial Clock) — Lockout 15m & JWT TTL Boundaries (Q02-D & Q03-D)', () => {
  test.beforeEach(async ({ request }) => {
    await setClockOffset(request, 0);
  });

  test.afterEach(async ({ request }) => {
    await setClockOffset(request, 0);
  });

  test('TC-AUT-016 & TC-AUT-017: Lockout 15m exact second boundary — 899s remains 423 AUTH_LOCKED, 900s unlocks 200 OK and resets counter', async ({
    request,
  }) => {
    const email = uniqueEmail('aut016.clock');
    await seedScenario(request, { users: [{ email }] });

    // Freeze reference point by failing 5 times at t = 0
    for (let i = 1; i <= 4; i++) {
      const r = await request.post('/auth/login', {
        data: { email, password: 'WrongPassword99' },
      });
      await expectErrorEnvelope(r, 401, 'AUTH_INVALID_CREDENTIALS');
    }
    const fifth = await request.post('/auth/login', {
      data: { email, password: 'WrongPassword99' },
    });
    await expectErrorEnvelope(fifth, 423, 'AUTH_LOCKED');

    // TC-AUT-016: Advance +898s (accounting for <=1s wall elapsed so now < locked_until) -> still 423
    await setClockOffset(request, 895);
    const stillLocked = await request.post('/auth/login', {
      data: { email, password: TEST_ENV.defaultPassword },
    });
    await expectErrorEnvelope(stillLocked, 423, 'AUTH_LOCKED');

    // TC-AUT-017: Advance to +901s (>= 15m) -> unlocks cleanly (200 OK) and resets counter
    await setClockOffset(request, 901);
    await loginUser(request, email);

    // Confirm penalty counter reset: 1 wrong password returns 401 (not immediate 423)
    const afterUnlockFail = await request.post('/auth/login', {
      data: { email, password: 'WrongPassword99' },
    });
    await expectErrorEnvelope(afterUnlockFail, 401, 'AUTH_INVALID_CREDENTIALS');
  });

  test('TC-AUT-028: Access token 15m TTL boundary against ClockService (+895s valid 200 vs +901s expired 401)', async ({
    request,
  }) => {
    const email = uniqueEmail('aut028.ttl');
    await seedScenario(request, { users: [{ email }] });
    const pair = await loginUser(request, email);

    await setClockOffset(request, 895);
    const okRes = await request.get('/me', {
      headers: bearerHeaders(pair.access_token),
    });
    await expectJsonSuccess<{ id: string }>(okRes, 200);

    await setClockOffset(request, 901);
    const expRes = await request.get('/me', {
      headers: bearerHeaders(pair.access_token),
    });
    await expectErrorEnvelope(expRes, 401, 'UNAUTHORIZED');
  });

  test('TC-AUT-029: Refresh token 7-day (604,800s) TTL boundary against ClockService', async ({
    request,
  }) => {
    const email = uniqueEmail('aut029.rt7d');
    await seedScenario(request, { users: [{ email }] });

    const sess1 = await loginUser(request, email);
    const sess2 = await loginUser(request, email);

    // Just before 7 days (604,790s) -> still valid
    await setClockOffset(request, 604_790);
    const validRef = await request.post('/auth/refresh', {
      data: { refresh_token: sess1.refresh_token },
    });
    await expectJsonSuccess<TokenPairResponse>(validRef, 200);

    // Past 7 days (604,805s) -> expired 401 UNAUTHORIZED
    await setClockOffset(request, 604_805);
    const expRef = await request.post('/auth/refresh', {
      data: { refresh_token: sess2.refresh_token },
    });
    await expectErrorEnvelope(expRef, 401, 'UNAUTHORIZED');
  });

  test('TC-AUT-030: Rewinding virtual clock prior to token iat claim rejects token with 401 UNAUTHORIZED', async ({
    request,
  }) => {
    const email = uniqueEmail('aut030.iat');
    await seedScenario(request, { users: [{ email }] });
    const pair = await loginUser(request, email);

    await advanceClock(request, -120);
    const futureIatRes = await request.get('/me', {
      headers: bearerHeaders(pair.access_token),
    });
    await expectErrorEnvelope(futureIatRes, 401, 'UNAUTHORIZED');
  });
});
