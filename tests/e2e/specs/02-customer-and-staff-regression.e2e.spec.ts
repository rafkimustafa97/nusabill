import crypto from 'node:crypto';
import { expect, request as pwRequest, test } from '@playwright/test';
import { TEST_ENV } from '../../api/helpers/env';
import {
  advanceClock,
  runOrderExpiry,
  seedScenario,
  setClockOffset,
} from '../../api/helpers/test-hooks';
import { loadE2ePersonas, STORAGE_STATES } from '../helpers/personas';
import { OrderDetailPage, WalletPage } from '../pages/CustomerPortalPages';
import {
  LoginPage,
  NavbarComponent,
  RegisterPage,
} from '../pages/NavbarAndAuthPage';
import { CsOrdersPage, CsRefundsPage } from '../pages/StaffAndAdminPages';

test.describe('Module 10 (Part 2A — Customer Promo, Insufficient Balance, Cancel & Expiry Regression)', () => {
  test.use({ storageState: STORAGE_STATES.customer });

  test('TC-E2E-003 @regression: Promo cycle in UI — EXPIRED20 shows PROMO_EXPIRED [Kills BUG_PROMO_EXPIRED_OK], SULTAN25 shows PROMO_MIN_SPEND, HEMAT10 discounts total, then detach & re-apply', async ({
    page,
  }) => {
    const personas = loadE2ePersonas();
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    let orderId = '';
    try {
      const seeded = await seedScenario(apiCtx, {
        orders: [
          {
            customer_email: personas.customer.email,
            items: [{ sku: 'PULSA-REG-100K', qty: 1 }], // Rp100,000 (< Rp300,000 SULTAN25 min_spend)
            status: 'PENDING_PAYMENT',
          },
        ],
      });
      orderId = seeded.orders[0]!.id;
    } finally {
      await apiCtx.dispose();
    }

    const orderDetail = new OrderDetailPage(page);
    await page.goto(`/orders/${orderId}`);
    await orderDetail.waitForLoaded();

    // 1. Expired promo -> PROMO_EXPIRED (Primary UI killer of BUG_PROMO_EXPIRED_OK)
    await orderDetail.applyPromo('EXPIRED20');
    await expect(orderDetail.errorCode).toHaveText('PROMO_EXPIRED');
    await expect(orderDetail.discountAmount).toHaveAttribute('data-amount', '0');

    // 2. Min-spend unmet -> PROMO_MIN_SPEND
    await orderDetail.applyPromo('SULTAN25');
    await expect(orderDetail.errorCode).toHaveText('PROMO_MIN_SPEND');
    await expect(orderDetail.discountAmount).toHaveAttribute('data-amount', '0');

    // 3. Valid HEMAT10 (10% of 100k = 10k) -> discount 10,000, total 90,000
    await orderDetail.applyPromo('HEMAT10');
    await expect(orderDetail.discountAmount).toHaveAttribute('data-amount', '10000');
    await expect(orderDetail.totalAmount).toHaveAttribute('data-amount', '90000');

    // 4. Detach promo -> restores total 100,000, then re-apply HEMAT10
    await page.getByTestId('order-promo-remove').click();
    await expect(orderDetail.discountAmount).toHaveAttribute('data-amount', '0');
    await expect(orderDetail.totalAmount).toHaveAttribute('data-amount', '100000');

    await orderDetail.applyPromo('HEMAT10');
    await expect(orderDetail.totalAmount).toHaveAttribute('data-amount', '90000');
  });

  test('TC-E2E-004 @regression: Insufficient wallet balance displays INSUFFICIENT_BALANCE + X-Request-Id while keeping order PENDING_PAYMENT', async ({
    browser,
  }) => {
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    const lowEmail = `e2e004.low.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    let orderId = '';
    try {
      const seeded = await seedScenario(apiCtx, {
        users: [
          {
            key: 'low_cust',
            email: lowEmail,
            role: 'CUSTOMER',
            status: 'ACTIVE',
            initial_balance: 50_000,
          },
        ],
        orders: [
          {
            customer_key: 'low_cust',
            items: [{ sku: 'PULSA-REG-200K', qty: 1 }], // Rp200,000 > Rp50,000 balance
            status: 'PENDING_PAYMENT',
          },
        ],
      });
      orderId = seeded.orders[0]!.id;
    } finally {
      await apiCtx.dispose();
    }

    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      const loginPage = new LoginPage(page);
      const orderDetail = new OrderDetailPage(page);

      await loginPage.goto();
      await loginPage.login(lowEmail, TEST_ENV.defaultPassword);
      await expect(page.getByTestId('catalog-heading-text')).toBeVisible();

      await page.goto(`/orders/${orderId}`);
      await orderDetail.waitForLoaded();
      await orderDetail.payButton.click();

      await expect(orderDetail.errorCode).toHaveText('INSUFFICIENT_BALANCE');
      await expect(page.getByTestId('order-error-request-id')).not.toBeEmpty();
      await expect(orderDetail.statusBadge).toHaveText('PENDING_PAYMENT');
    } finally {
      await ctx.close();
    }
  });

  test('TC-E2E-005 @regression: Cancelling an unpaid PENDING_PAYMENT order from UI transitions status to CANCELLED and hides unpaid actions panel', async ({
    page,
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
            status: 'PENDING_PAYMENT',
          },
        ],
      });
      orderId = seeded.orders[0]!.id;
    } finally {
      await apiCtx.dispose();
    }

    const orderDetail = new OrderDetailPage(page);
    await page.goto(`/orders/${orderId}`);
    await orderDetail.waitForLoaded();
    await expect(page.getByTestId('order-unpaid-actions-panel')).toBeVisible();

    await orderDetail.cancelButton.click();
    await expect(orderDetail.statusBadge).toHaveText('CANCELLED');
    await expect(page.getByTestId('order-unpaid-actions-panel')).toHaveCount(0);
  });

  test('TC-E2E-006 @regression: Order expires in UI after virtual clock advances +901s & expiry job runs (simultaneously proving transparent BFF refresh cookie rotation)', async ({
    browser,
  }) => {
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    const expEmail = `e2e006.exp.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    let orderId = '';
    const ctx = await browser.newContext();

    try {
      await setClockOffset(apiCtx, 0);
      const seeded = await seedScenario(apiCtx, {
        users: [{ key: 'exp_cust', email: expEmail, role: 'CUSTOMER', status: 'ACTIVE' }],
        orders: [
          {
            customer_key: 'exp_cust',
            items: [{ sku: 'PULSA-REG-50K', qty: 1 }],
            status: 'PENDING_PAYMENT',
          },
        ],
      });
      orderId = seeded.orders[0]!.id;

      const page = await ctx.newPage();
      const loginPage = new LoginPage(page);
      const orderDetail = new OrderDetailPage(page);

      // Login at t = 0 (issues 15m access cookie + 7d refresh cookie)
      await loginPage.goto();
      await loginPage.login(expEmail, TEST_ENV.defaultPassword);
      await expect(page.getByTestId('catalog-heading-text')).toBeVisible();

      // Shift clock +901s (> 15m: both order AND access token expire) and trigger expiry job
      await advanceClock(apiCtx, 901);
      await runOrderExpiry(apiCtx);

      // Open /orders/[id]: Next.js BFF transparently rotates refresh_token and renders EXPIRED order!
      await page.goto(`/orders/${orderId}`);
      await orderDetail.waitForLoaded();
      await expect(orderDetail.statusBadge).toHaveText('EXPIRED');
      await expect(page.getByTestId('order-unpaid-actions-panel')).toHaveCount(0);
    } finally {
      await setClockOffset(apiCtx, 0);
      await ctx.close();
      await apiCtx.dispose();
    }
  });
});

test.describe('Module 10 (Part 2B — Staff Refund Escalation, SoD BR-23, Admin Audit, & Public Auth Flows)', () => {
  test('TC-E2E-010 @rbac: Refund ceiling escalation (> Rp500,000, BR-06) — CS fails to approve Rp1,000,000 with REFUND_LIMIT_EXCEEDED [Kills BUG_CS_REFUND_LIMIT], then ADMIN approves', async ({
    browser,
  }) => {
    const personas = loadE2ePersonas();
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    let orderId = '';
    let refundId = '';
    try {
      const seeded = await seedScenario(apiCtx, {
        orders: [
          {
            customer_email: personas.customer.email,
            items: [{ sku: 'VOUCHER-BELANJA-500K', qty: 2 }], // Rp1,000,000 > Rp500,000 CS limit
            status: 'REFUND_REQUESTED',
            refund_reason: 'Uji eskalasi plafon refund Rp1 juta di UI',
          },
        ],
      });
      orderId = seeded.orders[0]!.id;
      refundId = seeded.orders[0]!.refund_id!;
    } finally {
      await apiCtx.dispose();
    }

    const csContext = await browser.newContext({ storageState: STORAGE_STATES.cs });
    const adminContext = await browser.newContext({ storageState: STORAGE_STATES.admin });

    try {
      // 1. CS attempts to approve Rp1,000,000 -> sees REFUND_LIMIT_EXCEEDED
      const csPage = await csContext.newPage();
      const csRefunds = new CsRefundsPage(csPage);
      await csRefunds.goto();
      await csRefunds.filterByOrderId(orderId);
      await csPage.getByTestId(`cs-refunds-approve-${refundId}`).click();
      await expect(csRefunds.errorCode).toHaveText('REFUND_LIMIT_EXCEEDED');
      await expect(csPage.getByTestId(`cs-refunds-status-${refundId}`)).toHaveText('REQUESTED');

      // 2. ADMIN opens /cs/refunds and approves Rp1,000,000 -> APPROVED
      const adminPage = await adminContext.newPage();
      const adminRefunds = new CsRefundsPage(adminPage);
      await adminRefunds.goto();
      await adminRefunds.filterByOrderId(orderId);
      await adminPage.getByTestId(`cs-refunds-approve-${refundId}`).click();
      await expect(adminPage.getByTestId(`cs-refunds-status-${refundId}`)).toHaveText('APPROVED');
    } finally {
      await csContext.close();
      await adminContext.close();
    }
  });

  test('TC-E2E-011 @rbac: Segregation of Duties in UI (BR-23) — CS_1 submits on-behalf refund via /cs/orders dialog, CS_1 self-approve shows FORBIDDEN, then CS_2 approves', async ({
    browser,
  }) => {
    const personas = loadE2ePersonas();
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    const cs2Email = `e2e011.cs2.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    let orderId = '';
    try {
      const seeded = await seedScenario(apiCtx, {
        users: [{ email: cs2Email, role: 'CS', status: 'ACTIVE' }],
        orders: [
          {
            customer_email: personas.customer.email,
            items: [{ sku: 'PULSA-REG-100K', qty: 1 }],
            status: 'PAID',
          },
        ],
      });
      orderId = seeded.orders[0]!.id;
    } finally {
      await apiCtx.dispose();
    }

    const cs1Context = await browser.newContext({ storageState: STORAGE_STATES.cs });
    const cs2Context = await browser.newContext();

    try {
      const cs1Page = await cs1Context.newPage();
      const cs1Orders = new CsOrdersPage(cs1Page);
      const cs1Refunds = new CsRefundsPage(cs1Page);

      // 1. CS_1 submits on-behalf refund in /cs/orders dialog
      await cs1Orders.goto();
      await cs1Orders.filterByCustomerId(personas.customer.id);
      await cs1Page.getByTestId(`cs-orders-refund-open-${orderId}`).click();
      await expect(cs1Page.getByTestId('cs-orders-refund-dialog')).toBeVisible();
      await cs1Page
        .getByTestId('cs-orders-refund-reason-input')
        .fill('Diajukan oleh CS_1 atas nama pelanggan');
      await cs1Page.getByTestId('cs-orders-refund-submit').click();

      const toastText = (await cs1Page.getByTestId('toast-message-text').textContent()) ?? '';
      const uuidMatch = toastText.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(uuidMatch).not.toBeNull();
      const refundId = uuidMatch![0]!;

      // 2. CS_1 attempts to approve their own refund request -> FORBIDDEN (BR-23)
      await cs1Refunds.goto();
      await cs1Refunds.filterByOrderId(orderId);
      await cs1Page.getByTestId(`cs-refunds-approve-${refundId}`).click();
      await expect(cs1Refunds.errorCode).toHaveText('FORBIDDEN');
      await expect(cs1Page.getByTestId(`cs-refunds-status-${refundId}`)).toHaveText('REQUESTED');

      // 3. Peer CS_2 logs in and approves the refund -> APPROVED
      const cs2Page = await cs2Context.newPage();
      const cs2Login = new LoginPage(cs2Page);
      const cs2Refunds = new CsRefundsPage(cs2Page);
      await cs2Login.goto();
      await cs2Login.login(cs2Email, TEST_ENV.defaultPassword);
      await expect(cs2Page.getByTestId('cs-customers-heading-text')).toBeVisible();

      await cs2Refunds.goto();
      await cs2Refunds.filterByOrderId(orderId);
      await cs2Page.getByTestId(`cs-refunds-approve-${refundId}`).click();
      await expect(cs2Page.getByTestId(`cs-refunds-status-${refundId}`)).toHaveText('APPROVED');
    } finally {
      await cs1Context.close();
      await cs2Context.close();
    }
  });

  test('TC-E2E-013 @regression: Admin User Management & Forensic Audit Log JSON Inspector — Admin suspends user in /admin/users and inspects before/after payload in /admin/audit-logs', async ({
    browser,
  }) => {
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    const targetEmail = `e2e013.target.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    let targetUserId = '';
    try {
      const seeded = await seedScenario(apiCtx, {
        users: [{ email: targetEmail, role: 'CUSTOMER', status: 'ACTIVE' }],
      });
      targetUserId = seeded.users[0]!.id;
    } finally {
      await apiCtx.dispose();
    }

    const adminContext = await browser.newContext({ storageState: STORAGE_STATES.admin });
    try {
      const page = await adminContext.newPage();

      // 1. Search targetEmail in /admin/users and change status ACTIVE -> SUSPENDED
      await page.goto('/admin/users');
      await expect(page.getByTestId('admin-users-heading-text')).toBeVisible();
      await page.getByTestId('admin-users-search-input').fill(targetEmail);
      await page.getByTestId('admin-users-filter-submit').click();

      await expect(page.getByTestId(`admin-users-row-${targetUserId}`)).toBeVisible();
      await page.getByTestId(`admin-users-status-select-${targetUserId}`).selectOption('SUSPENDED');
      await page.getByTestId(`admin-users-save-${targetUserId}`).click();
      await expect(page.getByTestId('toast-message-text')).toContainText('SUSPENDED');

      // 2. Open /admin/audit-logs, filter USER_UPDATE + entity_id, and expand JSON payload viewer
      await page.goto('/admin/audit-logs');
      await expect(page.getByTestId('admin-audit-heading-text')).toBeVisible();
      await page.getByTestId('admin-audit-action-input').fill('USER_UPDATE');
      await page.getByTestId('admin-audit-entity-id-input').fill(targetUserId);
      await page.getByTestId('admin-audit-filter-submit').click();

      const firstToggle = page.locator('[data-testid^="admin-audit-toggle-"]').first();
      await expect(firstToggle).toBeVisible();
      const toggleTestId = (await firstToggle.getAttribute('data-testid'))!;
      const logId = toggleTestId.replace('admin-audit-toggle-', '');

      await firstToggle.click();
      const payloadRow = page.getByTestId(`admin-audit-payload-${logId}`);
      await expect(payloadRow).toBeVisible();
      await expect(payloadRow).toContainText('"status": "ACTIVE"');
      await expect(payloadRow).toContainText('"status": "SUSPENDED"');
    } finally {
      await adminContext.close();
    }
  });

  test('TC-E2E-016 @regression: Brute-Force 5x Login Lockout in UI (BR-08) transitions login-error-code from AUTH_INVALID_CREDENTIALS (1..4) to AUTH_LOCKED (5th)', async ({
    browser,
  }) => {
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    const lockEmail = `e2e016.lock.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    try {
      await seedScenario(apiCtx, {
        users: [{ email: lockEmail, role: 'CUSTOMER', status: 'ACTIVE' }],
      });
    } finally {
      await apiCtx.dispose();
    }

    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      const loginPage = new LoginPage(page);
      await loginPage.goto();

      for (let attempt = 1; attempt <= 4; attempt += 1) {
        await loginPage.login(lockEmail, `WrongPass${attempt}99`);
        await expect(loginPage.errorCode).toHaveText('AUTH_INVALID_CREDENTIALS');
      }

      // 5th consecutive failure locks the account for 15 minutes
      await loginPage.login(lockEmail, 'WrongPass599');
      await expect(loginPage.errorCode).toHaveText('AUTH_LOCKED');
    } finally {
      await ctx.close();
    }
  });

  test('TC-E2E-017 @regression: Change Password Modal, Session Cleanup on Logout, Protected Route ?next= Redirect, & Re-Login with New Password', async ({
    browser,
  }) => {
    const apiCtx = await pwRequest.newContext({ baseURL: TEST_ENV.apiBaseUrl });
    const pwdEmail = `e2e017.pwd.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    const newPassword = 'UpdatedPassword789';
    try {
      await seedScenario(apiCtx, {
        users: [{ email: pwdEmail, role: 'CUSTOMER', status: 'ACTIVE', initial_balance: 25_000 }],
      });
    } finally {
      await apiCtx.dispose();
    }

    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      const loginPage = new LoginPage(page);
      const navbar = new NavbarComponent(page);
      const walletPage = new WalletPage(page);

      await loginPage.goto();
      await loginPage.login(pwdEmail, TEST_ENV.defaultPassword);
      await expect(page.getByTestId('catalog-heading-text')).toBeVisible();

      // 1. Change password via navbar modal
      await navbar.changePassword(TEST_ENV.defaultPassword, newPassword);

      // 2. Logout -> attempt direct navigation to /wallet -> redirected to /login?next=%2Fwallet
      await navbar.logout();
      await page.goto('/wallet');
      await expect(loginPage.cardPanel).toBeVisible();
      expect(new URL(page.url()).searchParams.get('next')).toBe('/wallet');

      // 3. Login with newPassword -> automatically resumes into /wallet!
      await loginPage.login(pwdEmail, newPassword);
      await expect(walletPage.heading).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/wallet');
      expect(await walletPage.readBalanceInteger()).toBe(25_000);
    } finally {
      await ctx.close();
    }
  });

  test('TC-E2E-018 @regression: Self-service Customer Registration (/register) redirects to /login?registered=1 and initializes Rp0 wallet', async ({
    browser,
  }) => {
    const regEmail = `e2e018.reg.${crypto.randomUUID().slice(0, 8)}@nusabill.test`;
    const regPassword = 'FreshUser2026';

    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      const regPage = new RegisterPage(page);
      const loginPage = new LoginPage(page);
      const walletPage = new WalletPage(page);

      await regPage.goto();
      await regPage.register('Pelanggan Mandiri E2E', regEmail, regPassword);

      await expect(loginPage.cardPanel).toBeVisible();
      expect(new URL(page.url()).searchParams.get('registered')).toBe('1');
      await expect(page.getByTestId('toast-message-text')).toContainText('Registrasi berhasil');

      await loginPage.login(regEmail, regPassword);
      await expect(page.getByTestId('catalog-heading-text')).toBeVisible();

      await walletPage.goto();
      expect(await walletPage.readBalanceInteger()).toBe(0);
    } finally {
      await ctx.close();
    }
  });
});
