import { expect, Locator, Page } from '@playwright/test';

/**
 * POM for `/login` public page (`docs/UI_TESTIDS.md` §2).
 */
export class LoginPage {
  readonly page: Page;
  readonly cardPanel: Locator;
  readonly emailInput: Locator;
  readonly passwordInput: Locator;
  readonly submitButton: Locator;
  readonly errorCode: Locator;
  readonly registerLink: Locator;

  constructor(page: Page) {
    this.page = page;
    this.cardPanel = page.getByTestId('login-card-panel');
    this.emailInput = page.getByTestId('login-email-input');
    this.passwordInput = page.getByTestId('login-password-input');
    this.submitButton = page.getByTestId('login-submit-button');
    this.errorCode = page.getByTestId('login-error-code');
    this.registerLink = page.getByTestId('login-register-link');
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
 * POM for `/register` public page (`docs/UI_TESTIDS.md` §2).
 */
export class RegisterPage {
  readonly page: Page;
  readonly cardPanel: Locator;
  readonly fullNameInput: Locator;
  readonly emailInput: Locator;
  readonly passwordInput: Locator;
  readonly submitButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.cardPanel = page.getByTestId('register-card-panel');
    this.fullNameInput = page.getByTestId('register-fullname-input');
    this.emailInput = page.getByTestId('register-email-input');
    this.passwordInput = page.getByTestId('register-password-input');
    this.submitButton = page.getByTestId('register-submit-button');
  }

  async goto(): Promise<void> {
    await this.page.goto('/register');
    await expect(this.cardPanel).toBeVisible();
  }

  async register(fullName: string, email: string, password: string): Promise<void> {
    await this.fullNameInput.fill(fullName);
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
  readonly passwordModal: Locator;
  readonly passwordCurrentInput: Locator;
  readonly passwordNewInput: Locator;
  readonly passwordSubmitButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.headerBar = page.getByTestId('nav-header-bar');
    this.userRole = page.getByTestId('nav-user-role');
    this.userEmail = page.getByTestId('nav-user-email');
    this.menuList = page.getByTestId('nav-menu-list');
    this.logoutButton = page.getByTestId('nav-logout-button');
    this.changePasswordOpenButton = page.getByTestId('nav-change-password-open');
    this.passwordModal = page.getByTestId('password-modal-dialog');
    this.passwordCurrentInput = page.getByTestId('password-current-input');
    this.passwordNewInput = page.getByTestId('password-new-input');
    this.passwordSubmitButton = page.getByTestId('password-submit-button');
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

  async changePassword(currentPwd: string, newPwd: string): Promise<void> {
    await this.changePasswordOpenButton.click();
    await expect(this.passwordModal).toBeVisible();
    await this.passwordCurrentInput.fill(currentPwd);
    await this.passwordNewInput.fill(newPwd);
    await this.passwordSubmitButton.click();
    await expect(this.passwordModal).toHaveCount(0);
    await expect(this.page.getByTestId('toast-message-text')).toBeVisible();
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
