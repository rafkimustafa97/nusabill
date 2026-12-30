import { defineConfig } from '@playwright/test';
import { TEST_ENV } from './api/helpers/env';

/**
 * NusaBill Stage B Playwright Configuration.
 *
 * Execution Architecture (Anti-Flaky State Isolation):
 * 1. `globalSetup` runs `POST /test/reset` once before the suite so baseline users,
 *    30 products, 5 promos, virtual clock (0s), gateway mode (success), and bug flags (off) start clean.
 * 2. `api-parallel` executes stateless/isolated-seed API specs concurrently for speed.
 * 3. `api-serial` runs AFTER `api-parallel` with `workers: 1` for specs that mutate
 *    process-wide test hooks (`/test/reset`, `/test/clock`, `/test/payment-mode`, `/test/bugs`).
 */
export default defineConfig({
  testDir: '.',
  globalSetup: require.resolve('./global-setup'),
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
  ],
  use: {
    baseURL: TEST_ENV.apiBaseUrl,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'api-parallel',
      testDir: './api/specs',
      testIgnore: /.*\.serial\.spec\.ts$/,
      fullyParallel: true,
    },
    {
      name: 'api-serial',
      testDir: './api/specs',
      testMatch: /.*\.serial\.spec\.ts$/,
      dependencies: ['api-parallel'],
      fullyParallel: false,
      workers: 1,
    },
  ],
});
