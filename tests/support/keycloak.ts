import {expect, Page} from '@playwright/test';
import {Account} from './stack';

// the Keycloak login form a protected page redirects to
export async function signIn(page: Page, account: Account): Promise<void> {
  const username = page.locator('input#username');
  await expect(username).toBeVisible();
  await username.fill(account.username);
  await page.locator('input#password').fill(account.password);
  await page.locator('#kc-login').click();
  await expect(username).toBeHidden();
}
