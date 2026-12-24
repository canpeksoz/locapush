/**
 * The sign-in allow-list end to end (DECISIONS "M7 fixes" #1): a member from a domain that
 * `config/auth` lists stays signed in and reaches the workspace; a member from an unlisted domain
 * is signed straight back out.
 *
 * BOTH ACCOUNTS ARE MEMBERS OF THE SAME WORKSPACE (`operator`, as viewers) and both are verified
 * Google sign-ins, so the domain is the only difference between them. The third test deletes
 * `config/auth` and repeats the first account's sign-in: it is refused, which is the control that
 * the admission came from the configured list and from nothing else (a panel that admitted every
 * verified account would pass the first test and fail this one).
 *
 * Before 2026-11-09 the panel applied the hard lock (`locapush.com`) alone, and the first test
 * failed: the configured-domain account was signed out although every rule admits it.
 */
import { expect, test, type Browser, type Page, type TestInfo } from 'playwright/test';
import { FieldValue } from 'firebase-admin/firestore';
import { AUTH_CONFIG_DOC_PATH, DEFAULT_WORKSPACE_ID } from '@locapush/shared';
import { COBALT_PROJECT } from '../scripts/fixtures/cobalt.mjs';
import { adminDb } from './support/emulator';
import { resetCobalt } from './support/reset';
import { newV2Context } from './support/v2';

const CONFIGURED_DOMAIN = 'harbor.studio';
const CONFIGURED = { sub: 'e2e-allow-configured', email: `ext@${CONFIGURED_DOMAIN}` };
const UNLISTED = { sub: 'e2e-allow-unlisted', email: 'ext@not-listed.example' };

test.describe.configure({ mode: 'serial' });

/** Create (or reuse) a verified Google account in the Auth emulator, the way the seed does. */
async function googleAccount(account: { sub: string; email: string }): Promise<string> {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '';
  if (host === '') throw new Error('FIREBASE_AUTH_EMULATOR_HOST is not set.');
  const claims = { sub: account.sub, email: account.email, email_verified: true, name: 'Ext' };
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
  const body = (await response.json()) as { localId: string };
  return body.localId;
}

/** Make `uid` a viewer of the seeded workspace, as the server does (membership + memberUids). */
async function joinWorkspace(uid: string, email: string): Promise<void> {
  const db = adminDb();
  const workspace = db.doc(`workspaces/${DEFAULT_WORKSPACE_ID}`);
  await workspace.collection('members').doc(uid).set({ role: 'viewer', locales: [], email });
  await workspace.update({ memberUids: FieldValue.arrayUnion(uid) });
}

/** Sign in through the v2 sign-in page, picking `email` in the Auth emulator's account chooser. */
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

async function expectAdmitted(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/w\/operator$/);
  await expect(page.locator('[data-ui="v2"]').first()).toBeAttached();
  // Past the shell: the workspace's project, which only an admitted member can read.
  await expect(page.getByText(COBALT_PROJECT.name).first()).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: "can't sign in" })).toHaveCount(0);
}

async function expectRefused(page: Page, email: string): Promise<void> {
  await expect(page.getByRole('alert')).toContainText(`${email} can't sign in`);
  await expect(page.getByRole('button', { name: /Google/ })).toBeVisible();
  await expect(page).toHaveURL(/\/signin/);
  // Signed out for real, not only told so: a reload finds no session to resume.
  await page.reload();
  await expect(page.getByRole('button', { name: /Google/ })).toBeVisible();
  await expect(page).toHaveURL(/\/signin/);
}

test.beforeAll(async () => {
  await resetCobalt();
  for (const account of [CONFIGURED, UNLISTED]) {
    const uid = await googleAccount(account);
    await joinWorkspace(uid, account.email);
  }
  await adminDb()
    .doc(AUTH_CONFIG_DOC_PATH)
    .set({ allowedDomains: [CONFIGURED_DOMAIN] });
});

test.afterAll(async () => {
  await adminDb().doc(AUTH_CONFIG_DOC_PATH).delete();
});

test('a member from a configured domain stays signed in and reaches the workspace', async ({
  browser,
}, testInfo) => {
  const page = await signInAs(browser, testInfo, CONFIGURED.email);
  await expectAdmitted(page);
  // Still signed in after a reload: the persisted session passes the same check again.
  await page.reload();
  await expectAdmitted(page);
  await page.context().close();
});

test('a member from an unlisted domain is signed out (paired control)', async ({
  browser,
}, testInfo) => {
  const page = await signInAs(browser, testInfo, UNLISTED.email);
  await expectRefused(page, UNLISTED.email);
  await page.context().close();
});

test('with config/auth deleted, the configured-domain member is signed out too', async ({
  browser,
}, testInfo) => {
  await adminDb().doc(AUTH_CONFIG_DOC_PATH).delete();
  const page = await signInAs(browser, testInfo, CONFIGURED.email);
  await expectRefused(page, CONFIGURED.email);
  await page.context().close();
});
