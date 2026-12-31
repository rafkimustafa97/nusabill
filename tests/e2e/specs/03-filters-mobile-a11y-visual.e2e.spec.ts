import crypto from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, Page, request as pwRequest, test } from '@playwright/test';
import { TEST_ENV } from '../../api/helpers/env';
import { seedScenario } from '../../api/helpers/test-hooks';
import { loadE2ePersonas, STORAGE_STATES } from '../helpers/personas';
import { CatalogPage, OrderDetailPage, WalletPage } from '../pages/CustomerPortalPages';
import { LoginPage } from '../pages/NavbarAndAuthPage';

async function readRenderedCatalogPrices(page: Page): Promise<number[]> {
  const cells = page.locator('[data-testid^="catalog-price-"]');
  const count = await cells.count();
  const prices: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = await cells.nth(i).getAttribute('data-amount');
    prices.push(Number(raw ?? '0'));
  }
  return prices;
}

test.describe('Module 10 (Part 3A — Catalog/Order/Ledger Filters & Mobile 375x812 Viewport)', () => {
  test.use({ storageState: STORAGE_STATES.customer });

  test('TC-E2E-019 @regression: Catalog category, price-range, sort (price_asc / price_desc), pagination navigation, and filter reset in UI', async ({
    page,
  }) => {
    const catalog = new CatalogPage(page);
    await catalog.goto();

    // Baseline 30 active products at page_size=12 -> Page 1 of 3
    await expect(page.getByTestId('catalog-pagination-info')).toContainText('Total: 30 data');
    await page.getByTestId('catalog-pagination-next').click();
    await expect(page.getByTestId('catalog-pagination-info')).toContainText('Halaman 2 dari 3');

    // Filter DATA + min_price 20000 + max_price 100000 + sort price_asc
    await page.getByTestId('catalog-category-select').selectOption('DATA');
    await page.getByTestId('catalog-min-price-input').fill('20000');
    await page.getByTestId('catalog-max-price-input').fill('100000');
    await page.getByTestId('catalog-sort-select').selectOption('price_asc');
    await catalog.filterSubmit.click();

    await expect(page.getByTestId('catalog-products-table')).toBeVisible();
    const ascPrices = await readRenderedCatalogPrices(page);
    expect(ascPrices.length).toBeGreaterThan(0);
    for (let i = 0; i < ascPrices.length; i += 1) {
      expect(ascPrices[i]).toBeGreaterThanOrEqual(20_000);
      expect(ascPrices[i]).toBeLessThanOrEqual(100_000);
      if (i > 0) {
        expect(ascPrices[i]!).toBeGreaterThanOrEqual(ascPrices[i - 1]!);
      }
    }

    // Switch sort to price_desc
    await page.getByTestId('catalog-sort-select').selectOption('price_desc');
    await catalog.filterSubmit.click();
    await expect(page.getByTestId('catalog-products-table')).toBeVisible();
    const descPrices = await readRenderedCatalogPrices(page);
    for (let i = 1; i < descPrices.length; i += 1) {
      expect(descPrices[i]!).toBeLessThanOrEqual(descPrices[i - 1]!);
    }

    // Reset restores full 30-product catalog on Page 1
    await catalog.filterReset.click();
    await expect(page.getByTestId('catalog-pagination-info')).toContainText('Halaman 1 dari 3');
    await expect(page.getByTestId('catalog-pagination-info')).toContainText('Total: 30 data');
  });

  test('TC-E2E-020 @regression: Order history status filter (/orders, including empty-state) and Wallet ledger type filter (/wallet)', async ({
    browser,
  }) => {
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    const isoEmail = `e2e020.filter.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    let paidOrderId = '';
    try {
      const seeded = await seedScenario(apiCtx, {
        users: [
          {
            key: 'f_cust',
            email: isoEmail,
            role: 'CUSTOMER',
            status: 'ACTIVE',
            initial_balance: 100_000,
          },
        ],
        orders: [
          {
            customer_key: 'f_cust',
            items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
            status: 'PAID',
          },
        ],
      });
      paidOrderId = seeded.orders[0]!.id;
    } finally {
      await apiCtx.dispose();
    }

    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      const loginPage = new LoginPage(page);
      const walletPage = new WalletPage(page);

      await loginPage.goto();
      await loginPage.login(isoEmail, TEST_ENV.defaultPassword);
      await expect(page.getByTestId('catalog-heading-text')).toBeVisible();

      // 1. /orders: filter PAID shows paidOrderId; filter EXPIRED shows orders-empty-state
      await page.goto('/orders');
      await expect(page.getByTestId('orders-heading-text')).toBeVisible();
      await page.getByTestId('orders-status-select').selectOption('PAID');
      await page.getByTestId('orders-filter-submit').click();
      await expect(page.getByTestId(`orders-row-${paidOrderId}`)).toBeVisible();

      await page.getByTestId('orders-status-select').selectOption('EXPIRED');
      await page.getByTestId('orders-filter-submit').click();
      await expect(page.getByTestId('orders-empty-state')).toBeVisible();

      // 2. /wallet: filter PURCHASE shows 1 debit row; filter REFUND shows wallet-empty-state
      await walletPage.goto();
      await page.getByTestId('wallet-ledger-type-select').selectOption('PURCHASE');
      await expect(page.getByTestId('wallet-ledger-table')).toBeVisible();
      expect(
        await page.locator('[data-testid^="wallet-ledger-row-"]').count(),
      ).toBe(1);

      await page.getByTestId('wallet-ledger-type-select').selectOption('REFUND');
      await expect(page.getByTestId('wallet-empty-state')).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test('TC-E2E-021 @regression: Mobile Viewport (375x812 iPhone SE) — full login -> browse catalog -> product detail -> create & pay order with zero clipped action buttons', async ({
    browser,
  }) => {
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    const mobEmail = `e2e021.mob.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    try {
      await seedScenario(apiCtx, {
        users: [
          { email: mobEmail, role: 'CUSTOMER', status: 'ACTIVE', initial_balance: 100_000 },
        ],
      });
    } finally {
      await apiCtx.dispose();
    }

    const mobileCtx = await browser.newContext({
      viewport: { width: 375, height: 812 },
      isMobile: true,
      hasTouch: true,
    });

    try {
      const page = await mobileCtx.newPage();
      const loginPage = new LoginPage(page);
      const catalogPage = new CatalogPage(page);
      const orderDetail = new OrderDetailPage(page);

      await loginPage.goto();
      await loginPage.login(mobEmail, TEST_ENV.defaultPassword);
      await expect(catalogPage.heading).toBeVisible();

      // Ensure document root does not overflow horizontally beyond 375px viewport
      const docOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 2,
      );
      expect(docOverflow).toBe(true);

      // Search DATA-HARIAN-1GB -> open Product Detail page (/catalog/[id])
      await catalogPage.searchByQuery('DATA-HARIAN-1GB');
      await page.getByTestId('catalog-detail-link-DATA-HARIAN-1GB').click();

      await expect(page.getByTestId('product-detail-card')).toBeVisible();
      await page.getByTestId('product-qty-input').fill('2');
      await expect(page.getByTestId('product-subtotal-preview')).toContainText('16.000');
      await page.getByTestId('product-order-submit').click();

      // Pay order on mobile viewport
      await orderDetail.waitForLoaded();
      await orderDetail.payButton.scrollIntoViewIfNeeded();
      await expect(orderDetail.payButton).toBeVisible();
      await orderDetail.payWithWallet();
    } finally {
      await mobileCtx.close();
    }
  });
});

test.describe('Module 10 (Part 3B — WCAG 2.1 AA Accessibility Audit & Masked Visual Snapshots)', () => {
  test('TC-E2E-022 @regression: Automated WCAG 2.1 AA Accessibility Audit (@axe-core/playwright) reports 0 critical/serious violations across /login, /catalog, /wallet, /orders/[id], /cs/refunds, and /admin/products', async ({
    browser,
  }) => {
    const personas = loadE2ePersonas();
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    let sampleOrderId = '';
    try {
      const seeded = await seedScenario(apiCtx, {
        orders: [
          {
            customer_email: personas.customer.email,
            items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
            status: 'REFUND_REQUESTED',
          },
        ],
      });
      sampleOrderId = seeded.orders[0]!.id;
    } finally {
      await apiCtx.dispose();
    }

    const targets: ReadonlyArray<{
      label: string;
      path: string;
      readyTestId: string;
      storageState?: string;
    }> = [
      { label: '/login', path: '/login', readyTestId: 'login-card-panel' },
      {
        label: '/catalog',
        path: '/catalog',
        readyTestId: 'catalog-products-table',
        storageState: STORAGE_STATES.customer,
      },
      {
        label: '/wallet',
        path: '/wallet',
        readyTestId: 'wallet-balance-card',
        storageState: STORAGE_STATES.customer,
      },
      {
        label: '/orders/[id]',
        path: `/orders/${sampleOrderId}`,
        readyTestId: 'order-detail-card',
        storageState: STORAGE_STATES.customer,
      },
      {
        label: '/cs/refunds',
        path: '/cs/refunds',
        readyTestId: 'cs-refunds-table',
        storageState: STORAGE_STATES.cs,
      },
      {
        label: '/admin/products',
        path: '/admin/products',
        readyTestId: 'admin-products-table',
        storageState: STORAGE_STATES.admin,
      },
    ];

    const allSeriousOrCritical: Array<{
      page: string;
      id: string;
      impact: string | null | undefined;
      help: string;
      targets: unknown[];
    }> = [];

    for (const target of targets) {
      const ctx = await browser.newContext(
        target.storageState ? { storageState: target.storageState } : undefined,
      );
      try {
        const page = await ctx.newPage();
        await page.goto(target.path);
        await expect(page.getByTestId(target.readyTestId)).toBeVisible();

        const results = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze();

        for (const v of results.violations) {
          if (v.impact === 'critical' || v.impact === 'serious') {
            allSeriousOrCritical.push({
              page: target.label,
              id: v.id,
              impact: v.impact,
              help: v.help,
              targets: v.nodes.map((n) => n.target),
            });
          }
        }
      } finally {
        await ctx.close();
      }
    }

    expect(
      allSeriousOrCritical,
      `WCAG 2.1 AA critical/serious violations detected:\n${JSON.stringify(allSeriousOrCritical, null, 2)}`,
    ).toEqual([]);
  });

  test('TC-E2E-023 @regression: Visual / Print Layout Snapshot of HTML Invoice with dynamic masking (invoice-number, order-id, issued-at, paid-at)', async ({
    browser,
  }) => {
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    const visEmail = 'visual.invoice@nusabill.test';
    let orderId = '';
    try {
      const seeded = await seedScenario(apiCtx, {
        users: [
          {
            key: 'vis_cust',
            email: visEmail,
            full_name: 'Pelanggan Visual NusaBill',
            role: 'CUSTOMER',
            status: 'ACTIVE',
          },
        ],
        orders: [
          {
            customer_key: 'vis_cust',
            items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
            status: 'PAID',
          },
        ],
      });
      orderId = seeded.orders[0]!.id;
    } finally {
      await apiCtx.dispose();
    }

    const ctx = await browser.newContext({
      storageState: STORAGE_STATES.admin, // ADMIN can inspect any customer's invoice deterministically
      viewport: { width: 1024, height: 900 },
    });

    try {
      const page = await ctx.newPage();
      await page.goto(`/api/backend/orders/${orderId}/invoice`);
      const docCard = page.getByTestId('invoice-document-view');
      await expect(docCard).toBeVisible();

      await expect(docCard).toHaveScreenshot('invoice-html-print-layout.png', {
        mask: [
          page.getByTestId('invoice-number-text'),
          page.getByTestId('invoice-order-id'),
          page.getByTestId('invoice-issued-at'),
          page.getByTestId('invoice-paid-at'),
        ],
      });
    } finally {
      await ctx.close();
    }
  });

  test('TC-E2E-024 @regression: Visual Layout Snapshot of Customer Catalog (/catalog, 30 baseline items sorted by name) with dynamic user-email masking', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      storageState: STORAGE_STATES.customer,
      viewport: { width: 1280, height: 900 },
    });

    try {
      const page = await ctx.newPage();
      await page.goto('/catalog');
      await expect(page.getByTestId('catalog-products-table')).toBeVisible();
      await expect(page.getByTestId('catalog-pagination-info')).toContainText('Total: 30 data');

      await expect(page).toHaveScreenshot('customer-catalog-layout.png', {
        mask: [page.getByTestId('nav-user-email')],
      });
    } finally {
      await ctx.close();
    }
  });
});
