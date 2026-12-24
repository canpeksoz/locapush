import { expect, type Page } from 'playwright/test';
import { COBALT_USER } from '../../scripts/fixtures/cobalt.mjs';

/**
 * Sign in through the OLD UI's real button and the Auth emulator's own account picker.
 *
 * The account was created by `scripts/seed-cobalt.mjs`, so it is already listed; picking it is the
 * same Google popup flow a person goes through, with the emulator standing in for Google.
 *
 * `base` is where the old UI lives on this server: `''` on the rollback server, `/legacy` on the
 * cutover server (`support/servers.ts`). Lands on the old Projects screen.
 */
export async function signIn(page: Page, base = ''): Promise<void> {
  await page.goto(`${base}/`);
  const button = page.getByRole('button', { name: 'Sign in with Google' });
  await expect(button).toBeVisible();
  const popupPromise = page.waitForEvent('popup');
  await button.click();
  const popup = await popupPromise;
  await popup.waitForLoadState('domcontentloaded');
  // The emulator builds its account list by script after load; wait for the row, then click it.
  const account = popup.locator('li').filter({ hasText: COBALT_USER.email }).first();
  await expect(account).toBeVisible();
  await account.click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}
