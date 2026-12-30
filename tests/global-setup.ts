import { request } from '@playwright/test';
import { TEST_ENV } from './api/helpers/env';
import { BugFlagName, resetDatabase, setBugFlags } from './api/helpers/test-hooks';

/**
 * Global Setup: Ensure backend is reachable and reset DB + runtime state once
 * to a deterministic baseline before any API or E2E project executes.
 *
 * When `MUTATION_BUG_FLAG` is set (for Stage B mutation-kill verification),
 * enables that exact `BUG_*` runtime override immediately after `/test/reset`.
 */
async function globalSetup(): Promise<void> {
  const ctx = await request.newContext({
    baseURL: TEST_ENV.apiBaseUrl,
  });

  try {
    const healthRes = await ctx.get('/health');
    if (healthRes.status() !== 200) {
      throw new Error(
        `Backend health check failed (${healthRes.status()}): ${await healthRes.text()}`,
      );
    }

    await resetDatabase(ctx);

    const mutantFlag = process.env.MUTATION_BUG_FLAG?.trim() as BugFlagName | undefined;
    if (mutantFlag) {
      await setBugFlags(ctx, { [mutantFlag]: true });
    }
  } finally {
    await ctx.dispose();
  }
}

export default globalSetup;
