/**
 * Capture the built screens for the side-by-side visual pass against the design.
 *
 * Named `perf-*` so it inherits the eslint block that allows browser globals in
 * the bodies handed to page.evaluate.
 *
 *   pnpm visual-pass      # needs `pnpm dev` and a seeded project
 */
import { chromium } from 'playwright';

const PANEL = process.env.PERF_PANEL_URL ?? 'http://localhost:5173';
const EMAIL = process.env.PERF_EMAIL ?? 'cem@locapush.com';
const OUT = process.env.VISUAL_OUT ?? 'docs/visual-pass';

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();

await page.goto(PANEL, { waitUntil: 'domcontentloaded' });
await page.screenshot({ path: `${OUT}/00-signin.png` });

const popupPromise = page.waitForEvent('popup');
await page.getByRole('button', { name: /sign in with google/i }).click();
const popup = await popupPromise;
await popup.waitForLoadState('domcontentloaded');
// The emulator's account list is built by script after load; give it a beat
// before clicking, or the row can be replaced under the click.
await popup.waitForTimeout(1200);
// Clicking the row races with the emulator re-rendering its account list, and
// a lost click leaves the app on the sign-in screen with no error. Retry once.
const accountRow = popup.locator('li').filter({ hasText: EMAIL }).first();
await accountRow.click({ timeout: 15_000 });

const projectsHeading = page.getByRole('heading', { name: 'Projects' });
try {
  await projectsHeading.waitFor({ timeout: 20_000 });
} catch {
  if (!popup.isClosed()) await accountRow.click({ timeout: 15_000 }).catch(() => undefined);
  try {
    await projectsHeading.waitFor({ timeout: 25_000 });
  } catch (error) {
    await page.screenshot({ path: `${OUT}/failed-signin.png` });
    console.error('sign-in did not land. Page text:', (await page.innerText('body')).slice(0, 300));
    throw error;
  }
}
await page.screenshot({ path: `${OUT}/01-projects.png` });

await page.getByRole('button', { name: '+ New project' }).click();
await page.getByRole('dialog').waitFor({ timeout: 10_000 });
await page.screenshot({ path: `${OUT}/02-new-project-dialog.png` });
await page.keyboard.press('Escape');

await page.locator('a[href*="/keys"]').first().click();
await page.getByRole('grid', { name: 'Translation keys' }).waitFor({ timeout: 120_000 });
await page.waitForFunction(
  () => document.querySelectorAll('[data-cell$="::en"]').length > 5,
  undefined,
  {
    timeout: 120_000,
  },
);
await page.screenshot({ path: `${OUT}/03-keys-default.png` });

// A target cell in edit mode.
await page.locator('[role="gridcell"][data-cell*="::tr"]').first().click();
await page.locator('textarea').first().waitFor({ timeout: 15_000 });
await page.screenshot({ path: `${OUT}/04-keys-editing.png` });
await page.keyboard.press('Escape');

// Selection and the bulk bar.
// Row checkboxes only. `[aria-label^="Select "]` also matches the header's
// "Select all keys shown", and clicking that selected all 5,000 rows — the
// screenshot showed "5,000 selected" instead of the two the design shows.
const rowBoxes = page.locator('input[type="checkbox"][aria-label^="Select app."]');
await rowBoxes.nth(0).check();
await rowBoxes.nth(1).check();
await page.getByRole('region', { name: 'Bulk actions' }).waitFor({ timeout: 10_000 });
await page.screenshot({ path: `${OUT}/05-bulk-bar.png` });

// The delete confirm.
await page
  .getByRole('region', { name: 'Bulk actions' })
  .getByRole('button', { name: 'Delete' })
  .click();
await page.getByRole('dialog').waitFor({ timeout: 10_000 });
await page.screenshot({ path: `${OUT}/06-delete-confirm.png` });
await page.keyboard.press('Escape');

// The drawer.
await page.locator('[role="gridcell"] button').first().click();
await page.getByRole('complementary').first().waitFor({ timeout: 10_000 });
await page.screenshot({ path: `${OUT}/07-key-drawer.png` });
await page.keyboard.press('Escape');

// The new-key row.
await page
  .getByRole('button', { name: /New key/ })
  .first()
  .click();
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/08-new-key-row.png` });
await page.keyboard.press('Escape');

// The status filter chips with a filter on.
await page.getByRole('button', { name: /^Outdated/ }).click();
await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}/09-outdated-filter.png` });

console.log(`captured 10 screenshots into ${OUT}`);
await browser.close();
