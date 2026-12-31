import fs from 'node:fs';
import { expect, request as pwRequest, test as setup } from '@playwright/test';
import { TEST_ENV } from '../api/helpers/env';
import { seedScenario } from '../api/helpers/test-hooks';
import {
  AUTH_DIR,
  E2ePersonasMetadata,
  PERSONAS_METADATA_PATH,
  STORAGE_STATES,
} from './helpers/personas';

/**
 * Seed 3 dedicated isolated E2E personas via FastAPI `/test/seed` (never mutating the 3 API baseline
 * accounts) and capture their Next.js BFF `httpOnly` cookie `storageState` files (`ADR-017`).
 */
setup('Seed isolated E2E personas and capture customer/cs/admin BFF storageState', async () => {
  fs.mkdirSync(AUTH_DIR, { recursive: true });

  const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
  let personas: E2ePersonasMetadata;

  try {
    const seeded = await seedScenario(apiCtx, {
      users: [
        {
          key: 'e2e_customer',
          email: 'e2e.customer@nusabill.test',
          full_name: 'E2E Customer Persona',
          role: 'CUSTOMER',
          status: 'ACTIVE',
          initial_balance: 500_000,
        },
        {
          key: 'e2e_cs',
          email: 'e2e.cs@nusabill.test',
          full_name: 'E2E CS Persona',
          role: 'CS',
          status: 'ACTIVE',
        },
        {
          key: 'e2e_admin',
          email: 'e2e.admin@nusabill.test',
          full_name: 'E2E Admin Persona',
          role: 'ADMIN',
          status: 'ACTIVE',
        },
      ],
    });

    const cust = seeded.users.find((u) => u.key === 'e2e_customer')!;
    const cs = seeded.users.find((u) => u.key === 'e2e_cs')!;
    const adm = seeded.users.find((u) => u.key === 'e2e_admin')!;

    personas = {
      customer: { id: cust.id, email: cust.email },
      cs: { id: cs.id, email: cs.email },
      admin: { id: adm.id, email: adm.email },
    };
    fs.writeFileSync(PERSONAS_METADATA_PATH, JSON.stringify(personas, null, 2), 'utf-8');
  } finally {
    await apiCtx.dispose();
  }

  for (const [roleKey, email, statePath] of [
    ['CUSTOMER', personas.customer.email, STORAGE_STATES.customer],
    ['CS', personas.cs.email, STORAGE_STATES.cs],
    ['ADMIN', personas.admin.email, STORAGE_STATES.admin],
  ] as const) {
    const bffCtx = await pwRequest.newContext({ baseURL: TEST_ENV.bffBaseUrl });
    try {
      const loginRes = await bffCtx.post('/api/session/login', {
        data: { email, password: TEST_ENV.defaultPassword },
      });
      expect(
        loginRes.status(),
        `BFF login failed for ${roleKey} (${email}): ${await loginRes.text()}`,
      ).toBe(200);

      const body = (await loginRes.json()) as { user: { role: string; email: string } };
      expect(body.user.role).toBe(roleKey);
      await bffCtx.storageState({ path: statePath });
    } finally {
      await bffCtx.dispose();
    }
  }
});
