/**
 * A person from scratch (ruling 2026-11-11): a brand-new `locapush.com` Google account that
 * nobody invited signs in. The domain lock admits them, they have no workspace membership, and a
 * page without the shell says so, at `/` and at the address of a workspace they are not in, instead
 * of an empty Home with a "New project" button the server would refuse (production walk, 2026-11-10).
 *
 * THE PAIRED CONTROL: the seeded Owner, through the same sign-in, gets Home and its button; and
 * once the newcomer is invited (through the real callable, by the Owner's page) the same account
 * signs in again and reaches the workspace.
 */
import { expect, test, type Browser, type Page, type TestInfo } from 'playwright/test';
import { DEFAULT_WORKSPACE_ID } from '@locapush/shared';
import { COBALT_PROJECT } from '../scripts/fixtures/cobalt.mjs';
import { adminDb } from './support/emulator';
import { resetCobalt } from './support/reset';
import { newV2Context, signInV2 } from './support/v2';

const NEWCOMER = { sub: 'e2e-newcomer', email: 'yeni@locapush.com' };
const NO_WORKSPACE = "You're not in a workspace yet";
const NOT_THIS_ONE = "You can't open this workspace";

test.describe.configure({ mode: 'serial' });

/** Create a verified Google account in the Auth emulator, the way the seed does. */
async function googleAccount(account: { sub: string; email: string }): Promise<void> {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '';
  if (host === '') throw new Error('FIREBASE_AUTH_EMULATOR_HOST is not set.');
  const claims = { sub: account.sub, email: account.email, email_verified: true, name: 'Yeni' };
  const response = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=fake-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestUri: 'http://localhost',
        postBody: `id_token=${encodeURIComponent(JSON.stringify(claims))}&providerId=google.com`,
        returnSecureToken: true,
      }),
    },
  );
  if (!response.ok) throw new Error(`signInWithIdp: ${await response.text()}`);
}

async function signInAs(browser: Browser, testInfo: TestInfo, email: string): Promise<Page> {
  const context = await newV2Context(browser, testInfo);
  const page = await context.newPage();
  await page.goto('/signin');
  const button = page.getByRole('button', { name: /Google/ });
  await expect(button).toBeVisible();
  const popupPromise = page.waitForEvent('popup');
  await button.click();
  const popup = await popupPromise;
  await popup.waitForLoadState('domcontentloaded');
  const row = popup.locator('li').filter({ hasText: email }).first();
  await expect(row).toBeVisible();
  await row.click();
  return page;
}

test.beforeAll(async () => {
  await resetCobalt();
  await googleAccount(NEWCOMER);
});

test('a new account nobody invited is told it is in no workspace', async ({
  browser,
}, testInfo) => {
  const page = await signInAs(browser, testInfo, NEWCOMER.email);
  await expect(page.getByRole('heading', { name: NO_WORKSPACE })).toBeVisible();
  await expect(page).toHaveURL('/');
  await expect(page.getByText(NEWCOMER.email)).toBeVisible();
  await expect(page.getByRole('button', { name: 'New project' })).toHaveCount(0);
  await expect(page.getByText(COBALT_PROJECT.name)).toHaveCount(0);
  // By the address of a workspace: refused too, and nothing of the workspace is drawn around it.
  await page.goto('/w/operator/team');
  await expect(page.getByRole('heading', { name: NOT_THIS_ONE })).toBeVisible();
  await expect(page.getByText(NEWCOMER.email)).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  // It created nothing.
  const member = await adminDb()
    .collection(`workspaces/${DEFAULT_WORKSPACE_ID}/members`)
    .where('email', '==', NEWCOMER.email)
    .get();
  expect(member.size).toBe(0);
  await page.context().close();
});

test('control: the owner gets Home, and the newcomer gets in once invited', async ({
  browser,
}, testInfo) => {
  const context = await newV2Context(browser, testInfo);
  const owner = await context.newPage();
  await signInV2(owner);
  await expect(owner.getByRole('button', { name: 'New project' })).toBeVisible();
  await expect(owner.getByRole('heading', { name: NOT_THIS_ONE })).toHaveCount(0);

  await owner.goto('/w/operator/team');
  await owner.getByRole('button', { name: 'Invite', exact: true }).click();
  const dialog = owner.getByRole('dialog', { name: 'Invite people' });
  await dialog.getByRole('button', { name: /^Role/ }).click();
  await owner.getByRole('option', { name: 'Viewer', exact: true }).click();
  await dialog.getByLabel('Emails').fill(NEWCOMER.email);
  await dialog.getByRole('button', { name: 'Create invite', exact: true }).click();
  await expect(owner.getByRole('dialog', { name: 'Share the invite links' })).toBeVisible();
  await context.close();

  const page = await signInAs(browser, testInfo, NEWCOMER.email);
  await expect(page).toHaveURL(/\/w\/operator$/);
  await expect(page.getByText(COBALT_PROJECT.name).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: NOT_THIS_ONE })).toHaveCount(0);
  await page.context().close();
});
