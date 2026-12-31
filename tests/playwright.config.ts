import { defineConfig } from '@playwright/test';
import { TEST_ENV } from './api/helpers/env';

/**
 * NusaBill Stage B Playwright Configuration (API + Multi-Role Browser E2E).
 *
 * Execution Architecture (Anti-Flaky State Isolation):
 * 1. `globalSetup` runs `POST /test/reset` once before the suite so baseline users,
 *    30 products, 5 promos, virtual clock (0s), gateway mode (success), and bug flags (off) start clean.
 * 2. API Projects (`npm run test:api`):
 *    - `api-parallel`: executes stateless/isolated-seed API specs concurrently against FastAPI `:8000`.
 *    - `api-serial`: runs AFTER `api-parallel` with `workers: 1` for specs mutating process-wide test hooks.
 * 3. Browser E2E Projects (`npm run test:e2e` / `npm run test:smoke`):
 *    - `e2e-setup`: seeds dedicated isolated E2E personas and saves `httpOnly` cookie `storageState`
 *      (`.auth/customer.json`, `.auth/cs.json`, `.auth/admin.json`) via Next.js BFF `:3000`.
 *    - `e2e-chromium`: runs Chromium E2E specs sequentially (`workers: 1`) against Next.js BFF `:3000`.
 */
export default defineConfig({
  testDir: '.',
  globalSetup: require.resolve('./global-setup'),
  timeout: 45_000,
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFilePath}/{arg}-{platform}{ext}',
  expect: {
    timeout: 10_000,
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.02,
      animations: 'disabled',
    },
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
    screenshot: 'only-on-failure',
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
    {
      name: 'e2e-setup',
      testDir: './e2e',
      testMatch: /auth\.setup\.ts$/,
      use: {
        baseURL: TEST_ENV.bffBaseUrl,
      },
    },
    {
      name: 'e2e-chromium',
      testDir: './e2e/specs',
      testMatch: /.*\.e2e\.spec\.ts$/,
      dependencies: ['e2e-setup'],
      fullyParallel: false,
      workers: 1,
      use: {
        browserName: 'chromium',
        baseURL: TEST_ENV.bffBaseUrl,
        viewport: { width: 1280, height: 800 },
      },
    },
  ],
});
