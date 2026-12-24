/**
 * The M7 cutover (brief section 5, M7 step 1; docs/DECISIONS.md "M7 cutover"), on the emulator.
 *
 * Two dev servers (`support/servers.ts`): the cutover server, started with `VITE_UI_V2=true` as
 * production ships, and the rollback server, started with `VITE_UI_V2=false`. This spec holds:
 *   - which UI each server's `/` gives a browser with nothing in storage (both ways);
 *   - that `/legacy` is the old UI on the cutover server, and stays under `/legacy`;
 *   - the two links between the UIs, "Old interface" (v2 account menu) and "New interface" (old
 *     headers), each landing on the matching page;
 *   - that the rollback server offers no "New interface" (its `/` IS the old UI).
 * Nothing here writes project data, so no reset is needed; the redesign's own background writes
 * (presence, telemetry) land in the emulator.
 */
import { expect, test, type Browser, type BrowserContext, type Page } from 'playwright/test';
import { COBALT_PROJECT_ID } from '../scripts/fixtures/cobalt.mjs';
import { LEGACY, OLD_DEFAULT_URL, PANEL_URL } from './support/servers';
import { signIn } from './support/sign-in';

/** A fresh context on one server, with no UI opt-in in storage. */
async function freshContext(browser: Browser, baseURL: string): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    try {
      window.localStorage.removeItem('tms_ui_v2');
    } catch {
      // Not the panel's origin.
    }
  });
  return context;
}

async function expectV2(page: Page): Promise<void> {
  await expect(page.locator('[data-ui="v2"]').first()).toBeAttached();
}

async function expectOldUi(page: Page): Promise<void> {
  await expect(page.locator('[data-ui="v2"]')).toHaveCount(0);
}

/** Open the v2 account menu and follow "Old interface" (a page load, not a client navigation). */
async function openOldInterface(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Account: / }).click();
  await page.getByRole('menuitem', { name: 'Old interface' }).click();
}

test.describe('which UI a page load gets', () => {
  test('cutover server: the redesign at /, by the build default alone', async ({ browser }) => {
    const context = await freshContext(browser, PANEL_URL);
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
    await expect(page).toHaveURL(`${PANEL_URL}/signin`);
    await expectV2(page);
    expect(await page.evaluate(() => window.localStorage.getItem('tms_ui_v2'))).toBeNull();
    await expect(page.getByRole('button', { name: 'Sign in with Google' })).toHaveCount(0);
    await context.close();
  });

  test('rollback server: the old UI at /, as before the cutover', async ({ browser }) => {
    const context = await freshContext(browser, OLD_DEFAULT_URL);
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
    await expect(page).toHaveURL(`${OLD_DEFAULT_URL}/signin`);
    await expectOldUi(page);
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0);
    await context.close();
  });

  test('cutover server: /legacy is the old UI, and signing out sends it to /legacy/signin', async ({
    browser,
  }) => {
    const context = await freshContext(browser, PANEL_URL);
    const page = await context.newPage();
    await page.goto(`${LEGACY}/p/${COBALT_PROJECT_ID}/keys`);
    await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
    await expect(page).toHaveURL(`${PANEL_URL}${LEGACY}/signin`);
    await expectOldUi(page);
    await context.close();
  });
});

test.describe('the links between the two UIs', () => {
  test.describe.configure({ mode: 'serial' });

  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    context = await freshContext(browser, PANEL_URL);
    page = await context.newPage();
    await signIn(page, LEGACY);
    await expect(page).toHaveURL(`${PANEL_URL}${LEGACY}/projects`);
    await expectOldUi(page);
  });

  test.afterAll(async () => {
    await context.close();
  });

  test('"New interface" on the old project list opens the redesign Home', async () => {
    await page.getByRole('link', { name: 'New interface' }).click();
    await expect(page).toHaveURL(/\/w\/operator$/);
    await expectV2(page);
  });

  test('"Old interface" on Home opens the old project list', async () => {
    await openOldInterface(page);
    await expect(page).toHaveURL(`${PANEL_URL}${LEGACY}/projects`);
    await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
    await expectOldUi(page);
  });

  test('"Old interface" on Releases opens the old Publish tab of the same project', async () => {
    await page.goto(`/w/operator/p/${COBALT_PROJECT_ID}/releases`);
    await expectV2(page);
    await openOldInterface(page);
    await expect(page).toHaveURL(`${PANEL_URL}${LEGACY}/p/${COBALT_PROJECT_ID}/publish`);
    await expect(page.getByRole('heading', { name: 'Release history' })).toBeVisible();
    await expectOldUi(page);
  });

  test('"New interface" in the old project header returns to Releases', async () => {
    await page.getByRole('link', { name: 'New interface' }).click();
    await expect(page).toHaveURL(new RegExp(`/w/operator/p/${COBALT_PROJECT_ID}/releases$`));
    await expectV2(page);
  });
});

test('the rollback server offers no "New interface": its / is already the old UI', async ({
  browser,
}) => {
  const context = await freshContext(browser, OLD_DEFAULT_URL);
  const page = await context.newPage();
  await signIn(page);
  await expect(page).toHaveURL(`${OLD_DEFAULT_URL}/projects`);
  await expectOldUi(page);
  // The header is drawn (its account button is there), and the link is not in it.
  await expect(page.getByRole('button', { name: 'Account' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'New interface' })).toHaveCount(0);
  await context.close();
});
