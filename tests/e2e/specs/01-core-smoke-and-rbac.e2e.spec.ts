import crypto from 'node:crypto';
import { expect, request as pwRequest, test } from '@playwright/test';
import { bearerHeaders, loginUser } from '../../api/helpers/api-client';
import { TEST_ENV } from '../../api/helpers/env';
import { assertInvariantsOk, seedScenario } from '../../api/helpers/test-hooks';
import { loadE2ePersonas, STORAGE_STATES } from '../helpers/personas';
import {
  CatalogPage,
  CustomerRefundsPage,
  OrderDetailPage,
  WalletPage,
} from '../pages/CustomerPortalPages';
import {
  ForbiddenPage,
  LoginPage,
  NavbarComponent,
} from '../pages/NavbarAndAuthPage';
import {
  AdminProductsPage,
  AdminPromosPage,
  CsCustomersPage,
  CsOrdersPage,
  CsRefundsPage,
} from '../pages/StaffAndAdminPages';

test.describe('Module 10 (Part 1 — Core @smoke & @rbac) — Customer Golden Paths & Anti-IDOR', () => {
  test.use({ storageState: STORAGE_STATES.customer });

  test('TC-E2E-001 @smoke: Customer full purchase golden path — Wallet top-up -> Catalog quick-buy -> Pay with wallet -> Open embedded HTML Invoice iframe', async ({
    page,
  }) => {
    const walletPage = new WalletPage(page);
    const catalogPage = new CatalogPage(page);
    const orderDetail = new OrderDetailPage(page);

    // 1. Open /wallet, record starting balance, and top-up Rp100,000
    await walletPage.goto();
    const startBalance = await walletPage.readBalanceInteger();
    await walletPage.topUp(100_000);
    await expect
      .poll(async () => walletPage.readBalanceInteger())
      .toBe(startBalance + 100_000);

    // 2. Navigate to /catalog, filter PULSA-REG-50K (Rp50,000), and click Buy Now
    await catalogPage.goto();
    await catalogPage.quickBuySku('PULSA-REG-50K');

    // 3. On /orders/[id], verify PENDING_PAYMENT & pay via wallet
    const orderId = await orderDetail.waitForLoaded();
    await expect(orderDetail.statusBadge).toHaveText('PENDING_PAYMENT');
    expect(await orderDetail.readTotalInteger()).toBe(50_000);

    await orderDetail.payWithWallet();
    await expect(page.getByTestId('order-paid-text')).toBeVisible();

    // 4. Open embedded HTML Invoice preview iframe and verify NB-YYYYMM-XXXXXX & amounts inside iframe DOM
    await orderDetail.invoicePreviewToggle.click();
    await expect(
      orderDetail.invoiceIframe.getByTestId('invoice-document-view'),
    ).toBeVisible();
    await expect(
      orderDetail.invoiceIframe.getByTestId('invoice-number-text'),
    ).toHaveText(/^NB-\d{6}-\d{6}$/);
    await expect(
      orderDetail.invoiceIframe.getByTestId('invoice-order-id'),
    ).toHaveText(orderId);
    await expect(
      orderDetail.invoiceIframe.getByTestId('invoice-total-amount'),
    ).toHaveAttribute('data-amount', '50000');

    // 5. Verify wallet balance decreased by exact Rp50,000
    await walletPage.goto();
    expect(await walletPage.readBalanceInteger()).toBe(startBalance + 50_000);
  });

  test('TC-E2E-002 @smoke: Multi-item cart saved as DRAFT then submitted to PENDING_PAYMENT starts 15-minute expiry timer', async ({
    page,
  }) => {
    const catalogPage = new CatalogPage(page);
    const orderDetail = new OrderDetailPage(page);

    await catalogPage.goto();
    await catalogPage.addSkuToCart('DATA-HARIAN-1GB', 2); // 2 x 8,000 = 16,000
    await catalogPage.addSkuToCart('PULSA-REG-10K', 1); // 1 x 11,500 = 11,500 -> subtotal 27,500

    await catalogPage.cartDraftCheckbox.check();
    await catalogPage.cartCheckoutButton.click();

    await orderDetail.waitForLoaded();
    await expect(orderDetail.statusBadge).toHaveText('DRAFT');
    await expect(orderDetail.expiresText).toHaveCount(0);
    expect(await orderDetail.readTotalInteger()).toBe(27_500);

    await orderDetail.submitDraftButton.click();
    await expect(orderDetail.statusBadge).toHaveText('PENDING_PAYMENT');
    await expect(orderDetail.expiresText).toBeVisible();
  });

  test('TC-E2E-007 @rbac: Anti-IDOR UI (BR-07) — Customer navigating directly to another customer order URL sees NOT_FOUND without leaking victim data [Kills BUG_IDOR_ORDER]', async ({
    page,
  }) => {
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    let victimEmail = '';
    let victimOrderId = '';
    try {
      victimEmail = `victim.e2e007.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
      const seeded = await seedScenario(apiCtx, {
        users: [
          {
            key: 'victim',
            email: victimEmail,
            full_name: 'Secret Victim Owner',
            role: 'CUSTOMER',
            status: 'ACTIVE',
          },
        ],
        orders: [
          {
            customer_key: 'victim',
            items: [{ sku: 'VOUCHER-BELANJA-500K', qty: 1 }],
            status: 'PAID',
          },
        ],
      });
      victimOrderId = seeded.orders[0]!.id;
    } finally {
      await apiCtx.dispose();
    }

    await page.goto(`/orders/${victimOrderId}`);

    await expect(page.getByTestId('order-error-alert')).toBeVisible();
    await expect(page.getByTestId('order-error-code')).toHaveText('NOT_FOUND');
    await expect(page.getByTestId('order-detail-card')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(victimEmail);
    await expect(page.locator('body')).not.toContainText('500.000');
  });
});

test.describe('Module 10 (Part 1 — Multi-Role Workflows, RBAC 403 Matrix, & LSN-005 Regression)', () => {
  test('TC-E2E-008 @smoke @rbac: CS operational flow — Search customer directory -> Create on-behalf order -> Customer pays -> CS advances PAID -> PROCESSING -> COMPLETED', async ({
    browser,
  }) => {
    const personas = loadE2ePersonas();
    const csContext = await browser.newContext({ storageState: STORAGE_STATES.cs });
    const custContext = await browser.newContext({ storageState: STORAGE_STATES.customer });

    try {
      const csPage = await csContext.newPage();
      const custPage = await custContext.newPage();
      const csCustomers = new CsCustomersPage(csPage);
      const csOrders = new CsOrdersPage(csPage);

      // 1. CS searches customer in /cs/customers and clicks "Buat Order" shortcut
      await csCustomers.goto();
      await csCustomers.searchCustomer(personas.customer.email);
      await expect(
        csPage.getByTestId(`cs-customers-row-${personas.customer.id}`),
      ).toBeVisible();
      await csPage.getByTestId(`cs-customers-create-order-${personas.customer.id}`).click();

      // 2. Landed on /cs/orders?customer_id=<uuid> with UUID pre-filled -> create order
      await expect(csOrders.heading).toBeVisible();
      await expect(csOrders.customerIdInput).toHaveValue(personas.customer.id);
      await expect
        .poll(async () => csOrders.productSelect.locator('option').count())
        .toBeGreaterThan(0);
      await csOrders.createSubmit.click();

      const toastText = (await csPage.getByTestId('toast-message-text').textContent()) ?? '';
      const uuidMatch = toastText.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(uuidMatch, `Expected created order UUID in toast: "${toastText}"`).not.toBeNull();
      const createdOrderId = uuidMatch![0]!;

      // 3. Customer opens /orders/<createdOrderId> and pays via wallet
      const custOrderDetail = new OrderDetailPage(custPage);
      await custPage.goto(`/orders/${createdOrderId}`);
      await custOrderDetail.waitForLoaded();
      await custOrderDetail.payWithWallet();

      // 4. CS filters by customer on /cs/orders and progresses PAID -> PROCESSING -> COMPLETED
      await csOrders.filterByCustomerId(personas.customer.id);
      await expect(csPage.getByTestId(`cs-orders-status-${createdOrderId}`)).toHaveText('PAID');

      await csPage.getByTestId(`cs-orders-process-${createdOrderId}`).click();
      await expect(csPage.getByTestId(`cs-orders-status-${createdOrderId}`)).toHaveText(
        'PROCESSING',
      );

      await csPage.getByTestId(`cs-orders-complete-${createdOrderId}`).click();
      await expect(csPage.getByTestId(`cs-orders-status-${createdOrderId}`)).toHaveText(
        'COMPLETED',
      );
    } finally {
      await csContext.close();
      await custContext.close();
    }
  });

  test('TC-E2E-009 @smoke: Cross-role Refund cycle within CS limit (<= Rp500,000) — Customer requests refund -> CS approves -> Customer wallet balance is restored', async ({
    browser,
  }) => {
    const personas = loadE2ePersonas();
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    let orderId = '';
    try {
      const seeded = await seedScenario(apiCtx, {
        orders: [
          {
            customer_email: personas.customer.email,
            items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
            status: 'PAID',
          },
        ],
      });
      orderId = seeded.orders[0]!.id;
    } finally {
      await apiCtx.dispose();
    }

    const custContext = await browser.newContext({ storageState: STORAGE_STATES.customer });
    const csContext = await browser.newContext({ storageState: STORAGE_STATES.cs });

    try {
      const custPage = await custContext.newPage();
      const csPage = await csContext.newPage();
      const walletPage = new WalletPage(custPage);
      const orderDetail = new OrderDetailPage(custPage);
      const csRefunds = new CsRefundsPage(csPage);
      const custRefunds = new CustomerRefundsPage(custPage);

      await walletPage.goto();
      const balanceBeforeRefund = await walletPage.readBalanceInteger();

      // 1. Customer requests refund on /orders/[id]
      await custPage.goto(`/orders/${orderId}`);
      await orderDetail.waitForLoaded();
      await orderDetail.submitRefund('Pulsa belum masuk setelah 10 menit');

      // Extract refund UUID from toast banner
      const toastText = (await custPage.getByTestId('toast-message-text').textContent()) ?? '';
      const uuidMatch = toastText.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(uuidMatch).not.toBeNull();
      const refundId = uuidMatch![0]!;

      // 2. CS approves refund in /cs/refunds
      await csRefunds.goto();
      await csRefunds.filterByOrderId(orderId);
      await expect(csPage.getByTestId(`cs-refunds-status-${refundId}`)).toHaveText('REQUESTED');
      await csPage
        .getByTestId(`cs-refunds-reason-input-${refundId}`)
        .fill('Disetujui CS via UI');
      await csPage.getByTestId(`cs-refunds-approve-${refundId}`).click();
      await expect(csPage.getByTestId(`cs-refunds-status-${refundId}`)).toHaveText('APPROVED');

      // 3. Customer verifies APPROVED status on /refunds and +Rp50,000 restored on /wallet
      await custRefunds.goto();
      await expect(custPage.getByTestId(`refunds-status-${refundId}`)).toHaveText('APPROVED');

      await walletPage.goto();
      expect(await walletPage.readBalanceInteger()).toBe(balanceBeforeRefund + 50_000);
    } finally {
      await custContext.close();
      await csContext.close();
    }
  });

  test('TC-E2E-012 @smoke: Admin creates new catalog product & promo code via UI -> Customer sees SKU in catalog and applies new promo on order', async ({
    browser,
  }) => {
    const newSku = `E2E-DATA-${crypto.randomUUID().slice(0, 6)}`.toUpperCase();
    const newPromoCode = `E2EPROMO${crypto.randomUUID().slice(0, 5)}`.toUpperCase();

    const adminContext = await browser.newContext({ storageState: STORAGE_STATES.admin });
    const custContext = await browser.newContext({ storageState: STORAGE_STATES.customer });

    try {
      const adminPage = await adminContext.newPage();
      const custPage = await custContext.newPage();
      const adminProducts = new AdminProductsPage(adminPage);
      const adminPromos = new AdminPromosPage(adminPage);
      const catalogPage = new CatalogPage(custPage);
      const orderDetail = new OrderDetailPage(custPage);

      // 1. Admin creates new SKU (Rp60,000) and new FIXED promo (Rp12,000)
      await adminProducts.goto();
      await adminProducts.createProduct({
        sku: newSku,
        name: `Paket E2E ${newSku}`,
        category: 'DATA',
        price: 60_000,
        validityDays: 30,
        description: 'Produk baru dibuat Admin via E2E UI',
      });

      await adminPromos.goto();
      await adminPromos.createFixedPromo({
        code: newPromoCode,
        value: 12_000,
        minSpend: 50_000,
        quota: 10,
      });

      // 2. Customer finds newSku in /catalog, buys it, and applies newPromoCode -> 60,000 - 12,000 = 48,000
      await catalogPage.goto();
      await catalogPage.quickBuySku(newSku);

      await orderDetail.waitForLoaded();
      expect(await orderDetail.readTotalInteger()).toBe(60_000);

      await orderDetail.applyPromo(newPromoCode);
      await expect(orderDetail.discountAmount).toHaveAttribute('data-amount', '12000');
      await expect(orderDetail.totalAmount).toHaveAttribute('data-amount', '48000');
    } finally {
      await adminContext.close();
      await custContext.close();

      // Soft-delete temporary E2E product & promo so baseline active catalog remains 30 items
      const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
      try {
        const adminTok = await loginUser(apiCtx, TEST_ENV.baselineEmails.admin);
        const prodsRes = await apiCtx.get(`/products?q=${encodeURIComponent(newSku)}`, {
          headers: bearerHeaders(adminTok.access_token),
        });
        if (prodsRes.ok()) {
          const prods = (await prodsRes.json()) as { items: Array<{ id: string; sku: string }> };
          for (const p of prods.items.filter((x) => x.sku === newSku)) {
            await apiCtx.delete(`/admin/products/${p.id}`, {
              headers: bearerHeaders(adminTok.access_token),
            });
          }
        }
        const promosRes = await apiCtx.get(
          `/admin/promos?q=${encodeURIComponent(newPromoCode)}`,
          { headers: bearerHeaders(adminTok.access_token) },
        );
        if (promosRes.ok()) {
          const promos = (await promosRes.json()) as {
            items: Array<{ id: string; code: string }>;
          };
          for (const pr of promos.items.filter((x) => x.code === newPromoCode)) {
            await apiCtx.delete(`/admin/promos/${pr.id}`, {
              headers: bearerHeaders(adminTok.access_token),
            });
          }
        }
      } finally {
        await apiCtx.dispose();
      }
    }
  });

  test('TC-E2E-014 @rbac: Data-Driven RBAC Navbar Menu & Direct-URL 403 Forbidden Matrix across CUSTOMER, CS, and ADMIN (no silent redirects)', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const matrix: ReadonlyArray<{
      role: 'CUSTOMER' | 'CS' | 'ADMIN';
      storageState: string;
      homePath: string;
      expectedMenuIds: string[];
      forbiddenRoutes: Array<{ path: string; expectedRequiredSubstring: string }>;
    }> = [
      {
        role: 'CUSTOMER',
        storageState: STORAGE_STATES.customer,
        homePath: '/catalog',
        expectedMenuIds: [
          'nav-catalog-link',
          'nav-orders-link',
          'nav-wallet-link',
          'nav-refunds-link',
        ],
        forbiddenRoutes: [
          { path: '/cs/customers', expectedRequiredSubstring: 'CS' },
          { path: '/cs/orders', expectedRequiredSubstring: 'CS' },
          { path: '/cs/refunds', expectedRequiredSubstring: 'CS' },
          { path: '/admin/products', expectedRequiredSubstring: 'ADMIN' },
          { path: '/admin/promos', expectedRequiredSubstring: 'ADMIN' },
          { path: '/admin/users', expectedRequiredSubstring: 'ADMIN' },
          { path: '/admin/audit-logs', expectedRequiredSubstring: 'ADMIN' },
        ],
      },
      {
        role: 'CS',
        storageState: STORAGE_STATES.cs,
        homePath: '/cs/customers',
        expectedMenuIds: [
          'nav-cs-customers-link',
          'nav-cs-orders-link',
          'nav-cs-refunds-link',
        ],
        forbiddenRoutes: [
          { path: '/catalog', expectedRequiredSubstring: 'CUSTOMER' },
          { path: '/orders', expectedRequiredSubstring: 'CUSTOMER' },
          { path: '/wallet', expectedRequiredSubstring: 'CUSTOMER' },
          { path: '/refunds', expectedRequiredSubstring: 'CUSTOMER' },
          { path: '/admin/products', expectedRequiredSubstring: 'ADMIN' },
          { path: '/admin/promos', expectedRequiredSubstring: 'ADMIN' },
          { path: '/admin/users', expectedRequiredSubstring: 'ADMIN' },
          { path: '/admin/audit-logs', expectedRequiredSubstring: 'ADMIN' },
        ],
      },
      {
        role: 'ADMIN',
        storageState: STORAGE_STATES.admin,
        homePath: '/admin/products',
        expectedMenuIds: [
          'nav-admin-products-link',
          'nav-admin-promos-link',
          'nav-admin-users-link',
          'nav-admin-audit-logs-link',
          'nav-cs-customers-link',
          'nav-cs-orders-link',
          'nav-cs-refunds-link',
        ],
        forbiddenRoutes: [
          { path: '/catalog', expectedRequiredSubstring: 'CUSTOMER' },
          { path: '/orders', expectedRequiredSubstring: 'CUSTOMER' },
          { path: '/wallet', expectedRequiredSubstring: 'CUSTOMER' },
          { path: '/refunds', expectedRequiredSubstring: 'CUSTOMER' },
        ],
      },
    ];

    for (const profile of matrix) {
      const ctx = await browser.newContext({ storageState: profile.storageState });
      try {
        const page = await ctx.newPage();
        const navbar = new NavbarComponent(page);
        const forbidden = new ForbiddenPage(page);

        await page.goto(profile.homePath, { waitUntil: 'domcontentloaded' });
        await navbar.expectAuthenticatedAs(profile.role);
        expect(await navbar.getVisibleMenuTestIds()).toEqual(profile.expectedMenuIds);

        for (const denied of profile.forbiddenRoutes) {
          await page.goto(denied.path, { waitUntil: 'domcontentloaded' });
          // URL MUST NOT silently redirect away from the requested forbidden path!
          expect(new URL(page.url()).pathname).toBe(denied.path);
          await forbidden.expectForbiddenFor(profile.role, denied.expectedRequiredSubstring);
        }
      } finally {
        await ctx.close();
      }
    }
  });

  test('TC-E2E-015 @smoke @rbac: Regression LSN-005 (Sequential Single-Tab Role Switch) — Logging out from /cs/customers then logging in as CUSTOMER in the SAME tab lands cleanly on /catalog (never 403)', async ({
    browser,
  }) => {
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    const ephCsEmail = `lsn005.cs.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    const ephCustEmail = `lsn005.cust.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    try {
      await seedScenario(apiCtx, {
        users: [
          { email: ephCsEmail, role: 'CS', status: 'ACTIVE' },
          { email: ephCustEmail, role: 'CUSTOMER', status: 'ACTIVE', initial_balance: 0 },
        ],
      });
    } finally {
      await apiCtx.dispose();
    }

    // Fresh unauthenticated browser tab (protects shared .auth/cs.json refresh token from logout revocation)
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const loginPage = new LoginPage(page);
      const navbar = new NavbarComponent(page);

      // 1. Login as CS -> lands on /cs/customers
      await loginPage.goto();
      await loginPage.login(ephCsEmail, TEST_ENV.defaultPassword);
      await expect(page.getByTestId('cs-customers-heading-text')).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/cs/customers');

      // 2. Click Logout from /cs/customers -> URL MUST be clean /login without stale ?next=%2Fcs%2Fcustomers
      await navbar.logout();
      const loginUrl = new URL(page.url());
      expect(loginUrl.pathname).toBe('/login');
      expect(loginUrl.searchParams.get('next')).toBeNull();

      // 3. In the exact same tab, login as CUSTOMER -> MUST land on /catalog (never forbidden-page-view!)
      await loginPage.login(ephCustEmail, TEST_ENV.defaultPassword);
      await expect(page.getByTestId('catalog-heading-text')).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/catalog');
      await expect(page.getByTestId('forbidden-page-view')).toHaveCount(0);

      await apiCtxCheckInvariants();
    } finally {
      await context.close();
    }
  });
});

async function apiCtxCheckInvariants(): Promise<void> {
  const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
  try {
    await assertInvariantsOk(apiCtx);
  } finally {
    await apiCtx.dispose();
  }
}
