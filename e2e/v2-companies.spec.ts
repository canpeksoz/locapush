/**
 * Company domains end to end (ruling 2026-11-09, DECISIONS "Company domains"): the workspace
 * Owner registers a company in Settings › Companies, invites someone at that domain from the Team
 * page, and the invitee signs in, joins and STAYS signed in across a reload. Everything goes
 * through the real UI and the real callables on the Functions emulator; nothing writes
 * `config/auth` or a company record by hand.
 *
 * THE PAIRED CONTROL: an address at a domain nobody registered is refused before anything is sent
 * (the invite dialog blocks it and links to Settings › Companies), and no invite document exists
 * for it afterwards; and the same invitee's domain was refused at sign-in BEFORE registration, so
 * the admission in the main test comes from the registration and from nothing else.
 */
import { expect, test, type Browser, type Page, type TestInfo } from 'playwright/test';
import { DEFAULT_WORKSPACE_ID } from '@locapush/shared';
import { COBALT_PROJECT } from '../scripts/fixtures/cobalt.mjs';
import { adminDb } from './support/emulator';
import { resetCobalt } from './support/reset';
import { newV2Context, signInV2 } from './support/v2';

const DOMAIN = 'kumru.studio';
const COMPANY = 'Kumru Studio';
const INVITEE = { sub: 'e2e-company-invitee', email: `deniz@${DOMAIN}` };
const UNREGISTERED = 'ece@not-registered.example';

test.describe.configure({ mode: 'serial' });

/** Create (or reuse) a verified Google account in the Auth emulator, the way the seed does. */
async function googleAccount(account: { sub: string; email: string }): Promise<void> {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '';
  if (host === '') throw new Error('FIREBASE_AUTH_EMULATOR_HOST is not set.');
  const claims = { sub: account.sub, email: account.email, email_verified: true, name: 'Deniz' };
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

/** Sign in through the v2 sign-in page as `email`, picked in the Auth emulator's chooser. */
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

async function invitesTo(email: string): Promise<number> {
  const found = await adminDb()
    .collection(`workspaces/${DEFAULT_WORKSPACE_ID}/invites`)
    .where('email', '==', email)
    .get();
  return found.size;
}

test.beforeAll(async () => {
  await resetCobalt();
  await googleAccount(INVITEE);
});

test('before registration the invitee cannot sign in (control for the admission below)', async ({
  browser,
}, testInfo) => {
  const page = await signInAs(browser, testInfo, INVITEE.email);
  await expect(page.getByRole('alert')).toContainText(`${INVITEE.email} can't sign in`);
  await expect(page.getByRole('alert')).toContainText(
    "This Google account's company is not registered in Locapush. Ask your workspace owner.",
  );
  await expect(page).toHaveURL(/\/signin/);
  await page.context().close();
});

test('owner registers a company, invites someone there, and they sign in and stay', async ({
  browser,
}, testInfo) => {
  const context = await newV2Context(browser, testInfo);
  const owner = await context.newPage();
  await signInV2(owner);

  // Settings › Companies, from the account menu.
  await owner.getByRole('button', { name: /^Account: / }).click();
  await owner.getByRole('menuitem', { name: 'Companies' }).click();
  await expect(owner).toHaveURL(/\/w\/operator\/settings\/companies$/);
  await expect(owner.getByRole('heading', { name: 'Companies', exact: true })).toBeVisible();
  const form = owner.getByRole('form', { name: 'Add a company' });
  await form.getByLabel('Company name').fill(COMPANY);
  await form.getByLabel('Email domain').fill(DOMAIN);
  await form.getByRole('button', { name: 'Add company' }).click();
  await expect(owner.getByText(`${COMPANY} registered`).first()).toBeVisible();
  await expect(owner.getByRole('button', { name: `Remove ${COMPANY} (${DOMAIN})` })).toBeVisible();
  // The callable moved both documents.
  expect(
    (await adminDb().doc(`workspaces/${DEFAULT_WORKSPACE_ID}/companies/${DOMAIN}`).get()).exists,
  ).toBe(true);
  expect((await adminDb().doc('config/auth').get()).get('allowedDomains')).toContain(DOMAIN);

  // Team › Invite.
  await owner.goto('/w/operator/team');
  await owner.getByRole('button', { name: 'Invite', exact: true }).click();
  const dialog = owner.getByRole('dialog', { name: 'Invite people' });
  await dialog.getByRole('button', { name: /^Role/ }).click();
  await owner.getByRole('option', { name: 'Viewer', exact: true }).click();
  await dialog.getByLabel('Emails').fill(INVITEE.email);
  await dialog.getByRole('button', { name: 'Create invite', exact: true }).click();
  const shared = owner.getByRole('dialog', { name: 'Share the invite links' });
  await expect(
    shared.getByRole('button', { name: `Copy invite link for ${INVITEE.email}` }),
  ).toBeVisible();
  expect(await invitesTo(INVITEE.email)).toBe(1);
  await context.close();

  // The invitee signs in, joins, and reaches the workspace's project.
  const page = await signInAs(browser, testInfo, INVITEE.email);
  await expect(page).toHaveURL(/\/w\/operator$/);
  await expect(page.getByText(COBALT_PROJECT.name).first()).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: "can't sign in" })).toHaveCount(0);
  // Still signed in after a reload: the persisted session passes the same check again.
  await page.reload();
  await expect(page).toHaveURL(/\/w\/operator$/);
  await expect(page.getByText(COBALT_PROJECT.name).first()).toBeVisible();
  const member = await adminDb()
    .collection(`workspaces/${DEFAULT_WORKSPACE_ID}/members`)
    .where('email', '==', INVITEE.email)
    .get();
  expect(member.size).toBe(1);
  await page.context().close();
});

test('an unregistered domain is refused before sending (paired control)', async ({
  browser,
}, testInfo) => {
  const context = await newV2Context(browser, testInfo);
  const owner = await context.newPage();
  await signInV2(owner);
  await owner.goto('/w/operator/team');
  await owner.getByRole('button', { name: 'Invite', exact: true }).click();
  const dialog = owner.getByRole('dialog', { name: 'Invite people' });
  await dialog.getByRole('button', { name: /^Role/ }).click();
  await owner.getByRole('option', { name: 'Viewer', exact: true }).click();
  await dialog.getByLabel('Emails').fill(UNREGISTERED);
  await expect(
    dialog.getByText(/not-registered\.example is not a\s+registered company/),
  ).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Create invite', exact: true })).toBeDisabled();
  const link = dialog.getByRole('link', { name: 'Settings › Companies' });
  await expect(link).toHaveAttribute('href', '/w/operator/settings/companies');

  // Paired within the dialog: the registered domain is accepted by the same field.
  await dialog.getByLabel('Emails').fill(`second@${DOMAIN}`);
  await expect(dialog.getByRole('link', { name: 'Settings › Companies' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Create invite', exact: true })).toBeEnabled();

  // Nothing was written for the refused address.
  expect(await invitesTo(UNREGISTERED)).toBe(0);
  // And the link leads somewhere real.
  await dialog.getByLabel('Emails').fill(UNREGISTERED);
  await dialog.getByRole('link', { name: 'Settings › Companies' }).click();
  await expect(owner).toHaveURL(/\/w\/operator\/settings\/companies$/);
  await expect(owner.getByRole('heading', { name: 'Companies', exact: true })).toBeVisible();
  await context.close();
});
