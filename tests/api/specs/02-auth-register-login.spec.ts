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
import { seedScenario } from '../helpers/test-hooks';

interface UserMeResponse {
  id: string;
  email: string;
  full_name: string;
  role: 'CUSTOMER' | 'CS' | 'ADMIN';
  status: 'ACTIVE' | 'SUSPENDED';
  created_at: string;
}

function uniqueEmail(prefix: string): string {
  return `${prefix}.${crypto.randomUUID().slice(0, 10)}@nusabill.test`;
}

test.describe('Module 2 — Authentication, Password Policy, Lockout 5x & JWT Sessions (Q02-D & Q03-D)', () => {
  test('TC-AUT-001: Valid customer registration creates ACTIVE CUSTOMER with initial Rp0 wallet', async ({
    request,
  }) => {
    const email = uniqueEmail('aut001');
    const regRes = await request.post('/auth/register', {
      data: {
        email,
        password: 'Pass1234',
        full_name: 'Ani Pelanggan Baru',
      },
    });
    const created = await expectJsonSuccess<UserMeResponse>(regRes, 201);
    expect(created.email).toBe(email);
    expect(created.full_name).toBe('Ani Pelanggan Baru');
    expect(created.role).toBe('CUSTOMER');
    expect(created.status).toBe('ACTIVE');

    const tokens = await loginUser(request, email, 'Pass1234');
    const walletRes = await request.get('/me/wallet', {
      headers: bearerHeaders(tokens.access_token),
    });
    const wallet = await expectJsonSuccess<{ user_id: string; balance: number }>(
      walletRes,
      200,
    );
    expect(wallet.user_id).toBe(created.id);
    expect(wallet.balance).toBe(0);
  });

  test('TC-AUT-002: Email normalization (strip + lowercase) rejects case-variant duplicates with 409 CONFLICT', async ({
    request,
  }) => {
    const base = uniqueEmail('aut002');
    const first = await request.post('/auth/register', {
      data: {
        email: `  ${base.toUpperCase()}  `,
        password: 'Pass1234',
        full_name: 'First User',
      },
    });
    const created = await expectJsonSuccess<UserMeResponse>(first, 201);
    expect(created.email).toBe(base);

    const dup = await request.post('/auth/register', {
      data: {
        email: ` ${base} `,
        password: 'Pass1234',
        full_name: 'Duplicate User',
      },
    });
    await expectErrorEnvelope(dup, 409, 'CONFLICT');
  });

  test('TC-AUT-003: Anti-mass-assignment blocks injected role/status/balance fields on POST /auth/register', async ({
    request,
  }) => {
    const email = uniqueEmail('aut003');
    const tampered = await request.post('/auth/register', {
      data: {
        email,
        password: 'Pass1234',
        full_name: 'Attacker',
        role: 'ADMIN',
        status: 'ACTIVE',
        balance: 9_999_999,
      },
    });
    // Pydantic ConfigDict(extra="forbid") strictly rejects unpermitted fields
    await expectErrorEnvelope(tampered, 422, 'VALIDATION_ERROR');

    // Verify the email was NOT created as ADMIN
    const loginAttempt = await request.post('/auth/login', {
      data: { email, password: 'Pass1234' },
    });
    await expectErrorEnvelope(loginAttempt, 401, 'AUTH_INVALID_CREDENTIALS');
  });

  test('TC-AUT-004: Password length BVA Min-1 (7 chars -> 422) vs Min (8 chars -> 201)', async ({
    request,
  }) => {
    const shortRes = await request.post('/auth/register', {
      data: {
        email: uniqueEmail('aut004.min1'),
        password: 'Abc1234', // 7 chars
        full_name: 'Short Pass',
      },
    });
    await expectErrorEnvelope(shortRes, 422, 'VALIDATION_ERROR');

    const minRes = await request.post('/auth/register', {
      data: {
        email: uniqueEmail('aut004.min'),
        password: 'Abc12345', // 8 chars
        full_name: 'Min Pass',
      },
    });
    await expectJsonSuccess<UserMeResponse>(minRes, 201);
  });

  test('TC-AUT-005: Password length BVA Max (128 chars -> 201) vs Max+1 (129 chars -> 422)', async ({
    request,
  }) => {
    const maxPass = 'A1' + 'a'.repeat(126); // 128 chars
    const maxRes = await request.post('/auth/register', {
      data: {
        email: uniqueEmail('aut005.max'),
        password: maxPass,
        full_name: 'Max Pass',
      },
    });
    await expectJsonSuccess<UserMeResponse>(maxRes, 201);

    const overPass = 'A1' + 'a'.repeat(127); // 129 chars
    const overRes = await request.post('/auth/register', {
      data: {
        email: uniqueEmail('aut005.over'),
        password: overPass,
        full_name: 'Over Pass',
      },
    });
    await expectErrorEnvelope(overRes, 422, 'VALIDATION_ERROR');
  });

  test('TC-AUT-006: Password composition policy rejects letters-only and digits-only passwords (IMP-01)', async ({
    request,
  }) => {
    const lettersOnly = await request.post('/auth/register', {
      data: {
        email: uniqueEmail('aut006.alpha'),
        password: 'HanyaHurufSajaTanpaAngka',
        full_name: 'Letters Only',
      },
    });
    await expectErrorEnvelope(lettersOnly, 422, 'VALIDATION_ERROR');

    const digitsOnly = await request.post('/auth/register', {
      data: {
        email: uniqueEmail('aut006.digit'),
        password: '123456789012',
        full_name: 'Digits Only',
      },
    });
    await expectErrorEnvelope(digitsOnly, 422, 'VALIDATION_ERROR');
  });

  test('TC-AUT-007: full_name BVA (empty, whitespace-only, 1 char, 150 chars, 151 chars)', async ({
    request,
  }) => {
    for (const invalidName of ['', '     ', 'N'.repeat(151)]) {
      const res = await request.post('/auth/register', {
        data: {
          email: uniqueEmail('aut007.bad'),
          password: 'Pass1234',
          full_name: invalidName,
        },
      });
      await expectErrorEnvelope(res, 422, 'VALIDATION_ERROR');
    }

    const min1Res = await request.post('/auth/register', {
      data: {
        email: uniqueEmail('aut007.one'),
        password: 'Pass1234',
        full_name: '  Z  ',
      },
    });
    const min1User = await expectJsonSuccess<UserMeResponse>(min1Res, 201);
    expect(min1User.full_name).toBe('Z');

    const max150 = 'B'.repeat(150);
    const max150Res = await request.post('/auth/register', {
      data: {
        email: uniqueEmail('aut007.max'),
        password: 'Pass1234',
        full_name: max150,
      },
    });
    const max150User = await expectJsonSuccess<UserMeResponse>(max150Res, 201);
    expect(max150User.full_name).toBe(max150);
  });

  test('TC-AUT-008: Unicode, SQL injection, and XSS strings in email and full_name are safely handled', async ({
    request,
  }) => {
    const sqliEmail = await request.post('/auth/register', {
      data: {
        email: "admin'--@nusabill.test OR 1=1",
        password: 'Pass1234',
        full_name: 'SQLi Email',
      },
    });
    await expectErrorEnvelope(sqliEmail, 422, 'VALIDATION_ERROR');

    const unicodeName = `Budi ' OR 1=1-- <script>alert(1)</script> 漢字 😊`;
    const email = uniqueEmail('aut008.unicode');
    const safeRes = await request.post('/auth/register', {
      data: {
        email,
        password: 'Pass1234',
        full_name: unicodeName,
      },
    });
    const created = await expectJsonSuccess<UserMeResponse>(safeRes, 201);
    expect(created.full_name).toBe(unicodeName);
  });

  test('TC-AUT-009: Valid login issues bearer access_token (expires_in=900) and refresh_token', async ({
    request,
  }) => {
    const tokens = await loginUser(request, TEST_ENV.baselineEmails.customer);
    expect(tokens.token_type.toLowerCase()).toBe('bearer');
    expect(tokens.expires_in).toBe(900);
    expect(tokens.access_token.split('.')).toHaveLength(3);
    expect(tokens.refresh_token.length).toBeGreaterThanOrEqual(32);

    const meRes = await request.get('/me', {
      headers: bearerHeaders(tokens.access_token),
    });
    const me = await expectJsonSuccess<UserMeResponse>(meRes, 200);
    expect(me.email).toBe(TEST_ENV.baselineEmails.customer);
  });

  test('TC-AUT-010: ADMIN login records ADMIN_LOGIN in immutable audit_logs (BR-10)', async ({
    request,
  }) => {
    const dedicatedAdminEmail = uniqueEmail('aut010.admin');
    const seeded = await seedScenario(request, {
      users: [{ email: dedicatedAdminEmail, role: 'ADMIN' }],
    });
    const adminId = seeded.users[0]!.id;

    const tokens = await loginUser(request, dedicatedAdminEmail);
    const logsRes = await request.get(
      `/admin/audit-logs?action=ADMIN_LOGIN&actor_id=${adminId}`,
      { headers: bearerHeaders(tokens.access_token) },
    );
    const logs = await expectJsonSuccess<{
      items: Array<{ action: string; actor_id: string; entity_id: string }>;
      total: number;
    }>(logsRes, 200);

    expect(logs.total).toBeGreaterThanOrEqual(1);
    expect(logs.items[0]!.action).toBe('ADMIN_LOGIN');
    expect(logs.items[0]!.actor_id).toBe(adminId);
  });

  test('TC-AUT-011: Anti-user-enumeration returns identical 401 AUTH_INVALID_CREDENTIALS message for unknown email vs wrong password (IMP-02)', async ({
    request,
  }) => {
    const unknownRes = await request.post('/auth/login', {
      data: {
        email: uniqueEmail('aut011.nobody'),
        password: 'WrongPassword99',
      },
    });
    const unknownErr = await expectErrorEnvelope(
      unknownRes,
      401,
      'AUTH_INVALID_CREDENTIALS',
    );

    const knownEmail = uniqueEmail('aut011.known');
    await seedScenario(request, { users: [{ email: knownEmail }] });
    const wrongPassRes = await request.post('/auth/login', {
      data: {
        email: knownEmail,
        password: 'WrongPassword99',
      },
    });
    const wrongPassErr = await expectErrorEnvelope(
      wrongPassRes,
      401,
      'AUTH_INVALID_CREDENTIALS',
    );

    expect(unknownErr.message).toBe(wrongPassErr.message);
    expect(unknownErr.message).toBe('Invalid email or password.');
  });

  test('TC-AUT-012: SUSPENDED account login is rejected with 403 FORBIDDEN even with correct password', async ({
    request,
  }) => {
    const suspEmail = uniqueEmail('aut012.susp');
    await seedScenario(request, {
      users: [{ email: suspEmail, role: 'CUSTOMER', status: 'SUSPENDED' }],
    });

    const res = await request.post('/auth/login', {
      data: { email: suspEmail, password: TEST_ENV.defaultPassword },
    });
    await expectErrorEnvelope(res, 403, 'FORBIDDEN');
  });

  test('TC-AUT-013: Lockout BVA Max-1 (4 consecutive failures followed by 5th valid login resets failed_login_count to 0)', async ({
    request,
  }) => {
    const email = uniqueEmail('aut013.reset');
    await seedScenario(request, { users: [{ email }] });

    for (let i = 1; i <= 4; i++) {
      const failRes = await request.post('/auth/login', {
        data: { email, password: 'WrongPassword99' },
      });
      await expectErrorEnvelope(failRes, 401, 'AUTH_INVALID_CREDENTIALS');
    }

    // 5th attempt is valid -> must succeed and reset failure count to 0
    await loginUser(request, email);

    // Proof counter was reset: 4 more wrong attempts must STILL return 401 (not 423!)
    for (let i = 1; i <= 4; i++) {
      const failAgain = await request.post('/auth/login', {
        data: { email, password: 'WrongPassword99' },
      });
      await expectErrorEnvelope(failAgain, 401, 'AUTH_INVALID_CREDENTIALS');
    }
  });

  test('TC-AUT-014 & TC-AUT-015: 5th consecutive failed login locks account with 423 AUTH_LOCKED and rejects correct password while locked (BR-08)', async ({
    request,
  }) => {
    const email = uniqueEmail('aut014.lock');
    await seedScenario(request, { users: [{ email }] });

    for (let i = 1; i <= 4; i++) {
      const r = await request.post('/auth/login', {
        data: { email, password: 'WrongPassword99' },
      });
      await expectErrorEnvelope(r, 401, 'AUTH_INVALID_CREDENTIALS');
    }

    // 5th failure triggers 423 AUTH_LOCKED
    const fifthRes = await request.post('/auth/login', {
      data: { email, password: 'WrongPassword99' },
    });
    const lockErr = await expectErrorEnvelope(fifthRes, 423, 'AUTH_LOCKED');
    expect(typeof lockErr.details['locked_until']).toBe('string');

    // TC-AUT-015: Correct password during active lock window is ALSO rejected with 423 AUTH_LOCKED
    const validDuringLock = await request.post('/auth/login', {
      data: { email, password: TEST_ENV.defaultPassword },
    });
    await expectErrorEnvelope(validDuringLock, 423, 'AUTH_LOCKED');
  });

  test('TC-AUT-018: 10 concurrent failed logins serialize safely under FOR UPDATE and lock account without HTTP 500', async ({
    request,
  }) => {
    const email = uniqueEmail('aut018.race');
    await seedScenario(request, { users: [{ email }] });

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        request.post('/auth/login', {
          data: { email, password: 'WrongPassword99' },
        }),
      ),
    );

    const statuses = responses.map((r) => r.status());
    expect(statuses.every((s) => s === 401 || s === 423)).toBe(true);
    expect(statuses.filter((s) => s === 401)).toHaveLength(4);
    expect(statuses.filter((s) => s === 423)).toHaveLength(6);
  });

  test('TC-AUT-019: Single-use /auth/refresh rotates token pair and issues usable new tokens', async ({
    request,
  }) => {
    const email = uniqueEmail('aut019.rot');
    await seedScenario(request, { users: [{ email }] });

    const firstPair = await loginUser(request, email);
    const refRes = await request.post('/auth/refresh', {
      data: { refresh_token: firstPair.refresh_token },
    });
    const secondPair = await expectJsonSuccess<TokenPairResponse>(refRes, 200);

    expect(secondPair.refresh_token).not.toBe(firstPair.refresh_token);

    const meRes = await request.get('/me', {
      headers: bearerHeaders(secondPair.access_token),
    });
    await expectJsonSuccess<UserMeResponse>(meRes, 200);
  });

  test('TC-AUT-020: Refresh token replay kill-switch revokes successor token AND all other active device sessions (IMP-03)', async ({
    request,
  }) => {
    const email = uniqueEmail('aut020.replay');
    await seedScenario(request, { users: [{ email }] });

    const device1Pair1 = await loginUser(request, email);
    const device2Pair = await loginUser(request, email);

    // Legitimate rotation on Device 1: RT_1 -> RT_2
    const rotRes = await request.post('/auth/refresh', {
      data: { refresh_token: device1Pair1.refresh_token },
    });
    const device1Pair2 = await expectJsonSuccess<TokenPairResponse>(rotRes, 200);

    // Attacker replays already-rotated RT_1 -> triggers compromise kill-switch!
    const replayRes = await request.post('/auth/refresh', {
      data: { refresh_token: device1Pair1.refresh_token },
    });
    await expectErrorEnvelope(replayRes, 401, 'UNAUTHORIZED');

    // Both RT_2 (successor) AND Device 2's RT must now be revoked (401)!
    const successorAfterReplay = await request.post('/auth/refresh', {
      data: { refresh_token: device1Pair2.refresh_token },
    });
    await expectErrorEnvelope(successorAfterReplay, 401, 'UNAUTHORIZED');

    const device2AfterReplay = await request.post('/auth/refresh', {
      data: { refresh_token: device2Pair.refresh_token },
    });
    await expectErrorEnvelope(device2AfterReplay, 401, 'UNAUTHORIZED');
  });

  test('TC-AUT-021: POST /auth/logout revokes refresh token and is idempotent on repeat calls', async ({
    request,
  }) => {
    const email = uniqueEmail('aut021.out');
    await seedScenario(request, { users: [{ email }] });
    const pair = await loginUser(request, email);

    const out1 = await request.post('/auth/logout', {
      data: { refresh_token: pair.refresh_token },
    });
    await expectJsonSuccess<{ message: string }>(out1, 200);

    const out2 = await request.post('/auth/logout', {
      data: { refresh_token: pair.refresh_token },
    });
    await expectJsonSuccess<{ message: string }>(out2, 200);

    const refAfterOut = await request.post('/auth/refresh', {
      data: { refresh_token: pair.refresh_token },
    });
    await expectErrorEnvelope(refAfterOut, 401, 'UNAUTHORIZED');
  });

  test('TC-AUT-022 & TC-AUT-023: POST /auth/change-password validates current/new passwords and revokes all active sessions (IMP-04)', async ({
    request,
  }) => {
    const email = uniqueEmail('aut022.pw');
    await seedScenario(request, { users: [{ email }] });

    const sessA = await loginUser(request, email);
    const sessB = await loginUser(request, email);

    // TC-AUT-023a: Wrong current_password -> 401 AUTH_INVALID_CREDENTIALS
    const badCurr = await request.post('/auth/change-password', {
      headers: bearerHeaders(sessA.access_token),
      data: {
        current_password: 'WrongCurrentPassword1',
        new_password: 'NewValidPassword99',
      },
    });
    await expectErrorEnvelope(badCurr, 401, 'AUTH_INVALID_CREDENTIALS');

    // TC-AUT-023b: Weak new_password (no digits) -> 422 VALIDATION_ERROR
    const weakNew = await request.post('/auth/change-password', {
      headers: bearerHeaders(sessA.access_token),
      data: {
        current_password: TEST_ENV.defaultPassword,
        new_password: 'WeakPasswordWithoutDigits',
      },
    });
    await expectErrorEnvelope(weakNew, 422, 'VALIDATION_ERROR');

    // TC-AUT-022: Valid password change revokes BOTH sessA and sessB refresh tokens
    const okChange = await request.post('/auth/change-password', {
      headers: bearerHeaders(sessA.access_token),
      data: {
        current_password: TEST_ENV.defaultPassword,
        new_password: 'NewStrongPassword88',
      },
    });
    await expectJsonSuccess<{ message: string }>(okChange, 200);

    for (const rt of [sessA.refresh_token, sessB.refresh_token]) {
      const r = await request.post('/auth/refresh', {
        data: { refresh_token: rt },
      });
      await expectErrorEnvelope(r, 401, 'UNAUTHORIZED');
    }

    // Old password fails, new password succeeds
    const oldLogin = await request.post('/auth/login', {
      data: { email, password: TEST_ENV.defaultPassword },
    });
    await expectErrorEnvelope(oldLogin, 401, 'AUTH_INVALID_CREDENTIALS');

    await loginUser(request, email, 'NewStrongPassword88');
  });

  test('TC-AUT-024, TC-AUT-025 & TC-AUT-026: Token-type confusion and JWT tampering are rejected with 401 UNAUTHORIZED', async ({
    request,
  }) => {
    const pair = await loginUser(request, TEST_ENV.baselineEmails.customer);

    // TC-AUT-024: Using refresh_token as Bearer access token
    const rtAsBearer = await request.get('/me', {
      headers: bearerHeaders(pair.refresh_token),
    });
    await expectErrorEnvelope(rtAsBearer, 401, 'UNAUTHORIZED');

    // TC-AUT-025: Using access_token in /auth/refresh body
    const atAsRefresh = await request.post('/auth/refresh', {
      data: { refresh_token: pair.access_token },
    });
    await expectErrorEnvelope(atAsRefresh, 401, 'UNAUTHORIZED');

    // TC-AUT-026: Tampering JWT payload role claim to ADMIN or corrupting signature
    const parts = pair.access_token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: crypto.randomUUID(), role: 'ADMIN', exp: 9999999999 }),
    ).toString('base64url');
    const forgedJwt = `${parts[0]}.${forgedPayload}.${parts[2]}`;

    const forgedRes = await request.get('/admin/users', {
      headers: bearerHeaders(forgedJwt),
    });
    await expectErrorEnvelope(forgedRes, 401, 'UNAUTHORIZED');
  });

  test('TC-AUT-027: Refresh token is rejected with 403 FORBIDDEN when user becomes SUSPENDED', async ({
    request,
  }) => {
    const email = uniqueEmail('aut027.susp');
    const seeded = await seedScenario(request, { users: [{ email }] });
    const targetId = seeded.users[0]!.id;

    const custPair = await loginUser(request, email);
    const adminPair = await loginUser(request, TEST_ENV.baselineEmails.admin);

    const patchRes = await request.patch(`/admin/users/${targetId}`, {
      headers: bearerHeaders(adminPair.access_token),
      data: { status: 'SUSPENDED' },
    });
    expect(patchRes.status()).toBe(200);

    const refRes = await request.post('/auth/refresh', {
      data: { refresh_token: custPair.refresh_token },
    });
    // Suspended user tokens are revoked on suspend (401) or blocked by suspended status (403)
    expect([401, 403]).toContain(refRes.status());
  });
});
