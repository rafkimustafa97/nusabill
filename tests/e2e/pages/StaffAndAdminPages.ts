import { expect, Locator, Page } from '@playwright/test';

/**
 * POM for CS Customer Directory (`/cs/customers`, `docs/UI_TESTIDS.md` §4).
 */
export class CsCustomersPage {
  readonly page: Page;
  readonly heading: Locator;
  readonly searchInput: Locator;
  readonly filterSubmit: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByTestId('cs-customers-heading-text');
    this.searchInput = page.getByTestId('cs-customers-search-input');
    this.filterSubmit = page.getByTestId('cs-customers-filter-submit');
  }

  async goto(): Promise<void> {
    await this.page.goto('/cs/customers');
    await expect(this.heading).toBeVisible();
  }

  async searchCustomer(query: string): Promise<void> {
    await this.searchInput.fill(query);
    await this.filterSubmit.click();
  }
}

/**
 * POM for CS Order Management (`/cs/orders`, `docs/UI_TESTIDS.md` §4).
 */
export class CsOrdersPage {
  readonly page: Page;
  readonly heading: Locator;
  readonly customerIdInput: Locator;
  readonly productSelect: Locator;
  readonly qtyInput: Locator;
  readonly createSubmit: Locator;
  readonly filterCustomerInput: Locator;
  readonly filterSubmit: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByTestId('cs-orders-heading-text');
    this.customerIdInput = page.getByTestId('cs-orders-customer-id-input');
    this.productSelect = page.getByTestId('cs-orders-product-select');
    this.qtyInput = page.getByTestId('cs-orders-qty-input');
    this.createSubmit = page.getByTestId('cs-orders-create-submit');
    this.filterCustomerInput = page.getByTestId('cs-orders-filter-customer-input');
    this.filterSubmit = page.getByTestId('cs-orders-filter-submit');
  }

  async goto(): Promise<void> {
    await this.page.goto('/cs/orders');
    await expect(this.heading).toBeVisible();
  }

  async filterByCustomerId(customerId: string): Promise<void> {
    await this.filterCustomerInput.fill(customerId);
    await this.filterSubmit.click();
  }
}

/**
 * POM for CS & Admin Refund Approval Queue (`/cs/refunds`, `docs/UI_TESTIDS.md` §4).
 */
export class CsRefundsPage {
  readonly page: Page;
  readonly heading: Locator;
  readonly orderIdInput: Locator;
  readonly filterSubmit: Locator;
  readonly errorCode: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByTestId('cs-refunds-heading-text');
    this.orderIdInput = page.getByTestId('cs-refunds-order-id-input');
    this.filterSubmit = page.getByTestId('cs-refunds-filter-submit');
    this.errorCode = page.getByTestId('cs-refunds-error-code');
  }

  async goto(): Promise<void> {
    await this.page.goto('/cs/refunds');
    await expect(this.heading).toBeVisible();
  }

  async filterByOrderId(orderId: string): Promise<void> {
    await this.orderIdInput.fill(orderId);
    await this.filterSubmit.click();
  }
}

/**
 * POM for Admin Product Management (`/admin/products`, `docs/UI_TESTIDS.md` §5).
 */
export class AdminProductsPage {
  readonly page: Page;
  readonly heading: Locator;
  readonly skuInput: Locator;
  readonly nameInput: Locator;
  readonly categorySelect: Locator;
  readonly priceInput: Locator;
  readonly validityInput: Locator;
  readonly descriptionInput: Locator;
  readonly submitButton: Locator;
  readonly searchInput: Locator;
  readonly filterSubmit: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByTestId('admin-products-heading-text');
    this.skuInput = page.getByTestId('admin-products-sku-input');
    this.nameInput = page.getByTestId('admin-products-name-input');
    this.categorySelect = page.getByTestId('admin-products-category-select');
    this.priceInput = page.getByTestId('admin-products-price-input');
    this.validityInput = page.getByTestId('admin-products-validity-input');
    this.descriptionInput = page.getByTestId('admin-products-description-input');
    this.submitButton = page.getByTestId('admin-products-submit-button');
    this.searchInput = page.getByTestId('admin-products-search-input');
    this.filterSubmit = page.getByTestId('admin-products-filter-submit');
  }

  async goto(): Promise<void> {
    await this.page.goto('/admin/products');
    await expect(this.heading).toBeVisible();
  }

  async createProduct(params: {
    sku: string;
    name: string;
    category: 'DATA' | 'PULSA' | 'VOUCHER';
    price: number;
    validityDays: number;
    description?: string;
  }): Promise<void> {
    await this.skuInput.fill(params.sku);
    await this.nameInput.fill(params.name);
    await this.categorySelect.selectOption(params.category);
    await this.priceInput.fill(String(params.price));
    await this.validityInput.fill(String(params.validityDays));
    if (params.description) {
      await this.descriptionInput.fill(params.description);
    }
    await this.submitButton.click();
    await expect(this.page.getByTestId('toast-message-text')).toContainText(params.sku);
  }
}

/**
 * POM for Admin Promo Management (`/admin/promos`, `docs/UI_TESTIDS.md` §5).
 */
export class AdminPromosPage {
  readonly page: Page;
  readonly heading: Locator;
  readonly codeInput: Locator;
  readonly typeSelect: Locator;
  readonly valueInput: Locator;
  readonly minSpendInput: Locator;
  readonly quotaInput: Locator;
  readonly submitButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByTestId('admin-promos-heading-text');
    this.codeInput = page.getByTestId('admin-promos-code-input');
    this.typeSelect = page.getByTestId('admin-promos-type-select');
    this.valueInput = page.getByTestId('admin-promos-value-input');
    this.minSpendInput = page.getByTestId('admin-promos-min-spend-input');
    this.quotaInput = page.getByTestId('admin-promos-quota-input');
    this.submitButton = page.getByTestId('admin-promos-submit-button');
  }

  async goto(): Promise<void> {
    await this.page.goto('/admin/promos');
    await expect(this.heading).toBeVisible();
  }

  async createFixedPromo(params: {
    code: string;
    value: number;
    minSpend: number;
    quota: number;
  }): Promise<void> {
    await this.codeInput.fill(params.code);
    await this.typeSelect.selectOption('FIXED');
    await this.valueInput.fill(String(params.value));
    await this.minSpendInput.fill(String(params.minSpend));
    await this.quotaInput.fill(String(params.quota));
    await this.submitButton.click();
    await expect(this.page.getByTestId('toast-message-text')).toContainText(params.code);
  }
}
