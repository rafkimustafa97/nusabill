import { expect, FrameLocator, Locator, Page } from '@playwright/test';

/**
 * POM for Customer Wallet (`/wallet`, `docs/UI_TESTIDS.md` §3.C).
 */
export class WalletPage {
  readonly page: Page;
  readonly heading: Locator;
  readonly balanceAmount: Locator;
  readonly topupAmountInput: Locator;
  readonly topupSubmit: Locator;
  readonly toastMessage: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByTestId('wallet-heading-text');
    this.balanceAmount = page.getByTestId('wallet-balance-amount');
    this.topupAmountInput = page.getByTestId('wallet-topup-amount-input');
    this.topupSubmit = page.getByTestId('wallet-topup-submit');
    this.toastMessage = page.getByTestId('toast-message-text');
  }

  async goto(): Promise<void> {
    await this.page.goto('/wallet');
    await expect(this.heading).toBeVisible();
    await expect(this.balanceAmount).not.toHaveText('...');
  }

  async readBalanceInteger(): Promise<number> {
    await expect(this.balanceAmount).not.toHaveText('...');
    const raw = await this.balanceAmount.getAttribute('data-amount');
    return Number(raw ?? '0');
  }

  async topUp(amount: number): Promise<void> {
    await this.topupAmountInput.fill(String(amount));
    await this.topupSubmit.click();
    await expect(this.toastMessage).toBeVisible();
  }
}

/**
 * POM for Customer Catalog (`/catalog`, `docs/UI_TESTIDS.md` §3.A).
 */
export class CatalogPage {
  readonly page: Page;
  readonly heading: Locator;
  readonly searchInput: Locator;
  readonly filterSubmit: Locator;
  readonly filterReset: Locator;
  readonly cartPanel: Locator;
  readonly cartDraftCheckbox: Locator;
  readonly cartCheckoutButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByTestId('catalog-heading-text');
    this.searchInput = page.getByTestId('catalog-search-input');
    this.filterSubmit = page.getByTestId('catalog-filter-submit');
    this.filterReset = page.getByTestId('catalog-filter-reset');
    this.cartPanel = page.getByTestId('catalog-cart-panel');
    this.cartDraftCheckbox = page.getByTestId('catalog-cart-draft-checkbox');
    this.cartCheckoutButton = page.getByTestId('catalog-cart-checkout-button');
  }

  async goto(): Promise<void> {
    await this.page.goto('/catalog');
    await expect(this.heading).toBeVisible();
    await expect(this.page.getByTestId('catalog-products-table')).toBeVisible();
  }

  async searchByQuery(q: string): Promise<void> {
    await this.searchInput.fill(q);
    await this.filterSubmit.click();
  }

  async quickBuySku(sku: string): Promise<void> {
    await this.searchByQuery(sku);
    const row = this.page.getByTestId(`catalog-row-${sku}`);
    await expect(row).toBeVisible();
    await this.page.getByTestId(`catalog-buy-now-${sku}`).click();
  }

  async addSkuToCart(sku: string, qty?: number): Promise<void> {
    await this.searchByQuery(sku);
    await expect(this.page.getByTestId(`catalog-row-${sku}`)).toBeVisible();
    await this.page.getByTestId(`catalog-add-cart-${sku}`).click();
    await expect(this.cartPanel).toBeVisible();
    if (qty !== undefined && qty !== 1) {
      await this.page.getByTestId(`catalog-cart-qty-${sku}`).fill(String(qty));
    }
  }
}

/**
 * POM for Order Detail & Embedded HTML Invoice Iframe (`/orders/[id]`, `docs/UI_TESTIDS.md` §3.B).
 */
export class OrderDetailPage {
  readonly page: Page;
  readonly detailCard: Locator;
  readonly idHeading: Locator;
  readonly statusBadge: Locator;
  readonly expiresText: Locator;
  readonly subtotalAmount: Locator;
  readonly discountAmount: Locator;
  readonly totalAmount: Locator;
  readonly promoInput: Locator;
  readonly promoApplyButton: Locator;
  readonly submitDraftButton: Locator;
  readonly payButton: Locator;
  readonly cancelButton: Locator;
  readonly invoicePreviewToggle: Locator;
  readonly invoiceIframe: FrameLocator;
  readonly refundReasonInput: Locator;
  readonly refundSubmitButton: Locator;
  readonly errorCode: Locator;

  constructor(page: Page) {
    this.page = page;
    this.detailCard = page.getByTestId('order-detail-card');
    this.idHeading = page.getByTestId('order-id-heading');
    this.statusBadge = page.getByTestId('order-status-badge');
    this.expiresText = page.getByTestId('order-expires-text');
    this.subtotalAmount = page.getByTestId('order-subtotal-amount');
    this.discountAmount = page.getByTestId('order-discount-amount');
    this.totalAmount = page.getByTestId('order-total-amount');
    this.promoInput = page.getByTestId('order-promo-input');
    this.promoApplyButton = page.getByTestId('order-promo-apply');
    this.submitDraftButton = page.getByTestId('order-submit-button');
    this.payButton = page.getByTestId('order-pay-button');
    this.cancelButton = page.getByTestId('order-cancel-button');
    this.invoicePreviewToggle = page.getByTestId('order-invoice-preview-toggle');
    this.invoiceIframe = page.frameLocator('[data-testid="order-invoice-iframe"]');
    this.refundReasonInput = page.getByTestId('order-refund-reason-input');
    this.refundSubmitButton = page.getByTestId('order-refund-submit');
    this.errorCode = page.getByTestId('order-error-code');
  }

  async waitForLoaded(): Promise<string> {
    await expect(this.detailCard).toBeVisible();
    return (await this.idHeading.textContent())!.trim();
  }

  async readTotalInteger(): Promise<number> {
    const raw = await this.totalAmount.getAttribute('data-amount');
    return Number(raw ?? '0');
  }

  async applyPromo(code: string): Promise<void> {
    await this.promoInput.fill(code);
    await this.promoApplyButton.click();
  }

  async payWithWallet(): Promise<void> {
    await this.payButton.click();
    await expect(this.statusBadge).toHaveText('PAID');
  }

  async submitRefund(reason: string): Promise<void> {
    await this.refundReasonInput.fill(reason);
    await this.refundSubmitButton.click();
    await expect(this.statusBadge).toHaveText('REFUND_REQUESTED');
  }
}

/**
 * POM for Customer Refunds List (`/refunds`, `docs/UI_TESTIDS.md` §3.C).
 */
export class CustomerRefundsPage {
  readonly page: Page;
  readonly heading: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByTestId('refunds-heading-text');
  }

  async goto(): Promise<void> {
    await this.page.goto('/refunds');
    await expect(this.heading).toBeVisible();
  }
}
