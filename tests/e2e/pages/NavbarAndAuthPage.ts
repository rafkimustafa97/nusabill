import { expect, Locator, Page } from '@playwright/test';

/**
 * POM for `/login` and `/register` public pages (`docs/UI_TESTIDS.md` §2).
 */
export class LoginPage {
  readonly page: Page;
  readonly cardPanel: Locator;
  readonly emailInput: Locator;
  readonly passwordInput: Locator;
  readonly submitButton: Locator;
  readonly errorCode: Locator;

  constructor(page: Page) {
    this.page = page;
    this.cardPanel = page.getByTestId('login-card-panel');
    this.emailInput = page.getByTestId('login-email-input');
    this.passwordInput = page.getByTestId('login-password-input');
    this.submitButton = page.getByTestId('login-submit-button');
    this.errorCode = page.getByTestId('login-error-code');
  }

  async goto(): Promise<void> {
    await this.page.goto('/login');
    await expect(this.cardPanel).toBeVisible();
  }

  async login(email: string, password: string): Promise<void> {
    await this.emailInput.fill(email);
    await this.passwordInput.fill(password);
    await this.submitButton.click();
  }
}

/**
 * POM for global Navbar, Role Badge, Logout, and Change Password Dialog (`docs/UI_TESTIDS.md` §1.A).
 */
export class NavbarComponent {
  readonly page: Page;
  readonly headerBar: Locator;
  readonly userRole: Locator;
  readonly userEmail: Locator;
  readonly menuList: Locator;
  readonly logoutButton: Locator;
  readonly changePasswordOpenButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.headerBar = page.getByTestId('nav-header-bar');
    this.userRole = page.getByTestId('nav-user-role');
    this.userEmail = page.getByTestId('nav-user-email');
    this.menuList = page.getByTestId('nav-menu-list');
    this.logoutButton = page.getByTestId('nav-logout-button');
    this.changePasswordOpenButton = page.getByTestId('nav-change-password-open');
  }

  async expectAuthenticatedAs(expectedRole: 'CUSTOMER' | 'CS' | 'ADMIN'): Promise<void> {
    await expect(this.userRole).toHaveText(expectedRole);
  }

  async getVisibleMenuTestIds(): Promise<string[]> {
    await expect(this.menuList).toBeVisible();
    const links = this.menuList.locator('a[data-testid]');
    const count = await links.count();
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const tid = await links.nth(i).getAttribute('data-testid');
      if (tid) ids.push(tid);
    }
    return ids;
  }

  async logout(): Promise<void> {
    await this.logoutButton.click();
    await expect(this.page.getByTestId('login-card-panel')).toBeVisible();
  }
}

/**
 * POM for the explicit in-place HTTP `403 FORBIDDEN` view (`docs/UI_TESTIDS.md` §1.B).
 */
export class ForbiddenPage {
  readonly page: Page;
  readonly container: Locator;
  readonly codeText: Locator;
  readonly currentRoleText: Locator;
  readonly requiredRolesText: Locator;
  readonly homeLink: Locator;

  constructor(page: Page) {
    this.page = page;
    this.container = page.getByTestId('forbidden-page-view');
    this.codeText = page.getByTestId('forbidden-code-text');
    this.currentRoleText = page.getByTestId('forbidden-current-role');
    this.requiredRolesText = page.getByTestId('forbidden-required-roles');
    this.homeLink = page.getByTestId('forbidden-home-link');
  }

  async expectForbiddenFor(
    expectedCurrentRole: 'CUSTOMER' | 'CS' | 'ADMIN',
    expectedRequiredSubstring: string,
  ): Promise<void> {
    await expect(this.container).toBeVisible();
    await expect(this.codeText).toHaveText('FORBIDDEN');
    await expect(this.currentRoleText).toHaveText(expectedCurrentRole);
    await expect(this.requiredRolesText).toContainText(expectedRequiredSubstring);
  }
}
