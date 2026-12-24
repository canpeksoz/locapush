/**
 * The golden path (brief section 7.3) on the REDESIGNED UI, flag on, at 1440x900 and 390x844.
 *
 * Same nine steps and negative as `golden-path.spec.ts` (old UI), against the same seed:
 * add a key -> bulk translate it with the v2 modal's defaults -> review tr -> publish with a note ->
 * an app fetches it -> roll back -> export. The engine is the one seam (see
 * `interceptBulkTranslation`): the shipped `runBulkTranslation` runs in the test process with a
 * fake engine, because no emulator has an engine credential.
 *
 * At 390 the same steps run through the phone layout (item 7): New key opens full screen, the key's
 * card is selected with its checkbox (no hover), and the bulk bar's Translate opens the modal as a
 * bottom sheet. The phone shows one language, so its "Shown now" is Turkish alone; step 4 picks
 * "All" there so that Spanish, which step 7 reads from the bundle, is translated too.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Locator, type Page } from 'playwright/test';
import { COBALT_PROJECT_ID } from '../scripts/fixtures/cobalt.mjs';
import { adminDb, bundleBaseUrl, fakeTranslation, fetchLiveBundle } from './support/emulator';
import { resetCobalt } from './support/reset';
import {
  horizontalOverflow,
  interceptBulkTranslation,
  isPhone,
  seriousAxeViolations,
  newV2Context,
  signInV2,
  type FakeRunEngine,
} from './support/v2';

const KEY = 'test.golden.path';
const SOURCE = 'Hello {name}';
const NOTE = 'golden';
const SEEDED_VERSION = 3;
const BASE = `/w/operator/p/${COBALT_PROJECT_ID}`;

test.describe.configure({ mode: 'serial' });

let page: Page;
let engine: FakeRunEngine;
let phone = false;

test.beforeAll(async ({ browser }, testInfo) => {
  await resetCobalt();
  const context = await newV2Context(browser, testInfo);
  phone = isPhone(testInfo);
  page = await context.newPage();
  engine = await interceptBulkTranslation(page);
});

test.afterAll(async () => {
  await page.context().close();
});

function keyDoc() {
  return adminDb().doc(`projects/${COBALT_PROJECT_ID}/keys/${KEY}`);
}

/** The Keys grid row of one key (desktop). */
function keyRow(name: string): Locator {
  return page
    .getByRole('row')
    .filter({ has: page.getByRole('checkbox', { name: `Select ${name}` }) });
}

/** A key's card in the phone list (item 7). */
function card(name: string): Locator {
  return page
    .getByRole('list', { name: 'Keys' })
    .getByRole('listitem')
    .filter({ has: page.getByText(name, { exact: true }) });
}

/** A cell by its accessible name, "<Language>: <text>". */
function cell(name: string, language: string): Locator {
  return keyRow(name).getByRole('gridcell', { name: new RegExp(`^${language}:`) });
}

async function search(text: string): Promise<void> {
  await page.getByRole('searchbox', { name: 'Search keys and translations' }).fill(text);
}

function nav(name: string): Locator {
  return page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true });
}

/** Go to a project section. On the phone the sidebar is a drawer behind "Open navigation". */
async function openSection(name: string): Promise<void> {
  if (phone) await page.getByRole('button', { name: 'Open navigation' }).click();
  await nav(name).click();
}

function history(): Locator {
  return page.getByRole('list', { name: 'Release history' });
}

test('1. signs in with the seeded @locapush.com account', async () => {
  await signInV2(page);
});

test('negative: publishing with no changes is disabled, and the screen says why', async () => {
  await page.goto(`${BASE}/releases`);
  await expect(page.getByRole('heading', { name: 'Releases', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review and publish' })).toBeDisabled();
  await expect(page.getByText(`No changes since v${String(SEEDED_VERSION)}.`)).toBeVisible();
});

test('2. opens the seeded Cobalt project', async () => {
  await page.goto('/w/operator');
  // The project card on Home, the same at both widths.
  await page.getByRole('main').getByRole('link', { name: 'Cobalt', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${BASE}$`));
  await openSection('Keys');
  await expect(page.getByRole('heading', { name: 'Keys 50', level: 1 })).toBeVisible();
});

test('3. adds test.golden.path with English "Hello {name}"', async () => {
  await page.getByRole('button', { name: 'New key' }).click();
  const dialog = page.getByRole('dialog', { name: 'New key' });
  if (phone) {
    // Full screen on the phone: the sheet covers the viewport once it has slid in.
    await expect(dialog).toHaveAttribute('data-layout', 'full-screen');
    await expect
      .poll(async () => {
        const box = await dialog.boundingBox();
        return [box?.x, box?.y, box?.width, box?.height];
      })
      .toEqual([0, 0, 390, 844]);
  }
  await dialog.getByRole('textbox', { name: 'Key' }).fill(KEY);
  await dialog.getByRole('textbox', { name: 'English text' }).fill(SOURCE);
  await dialog.getByRole('button', { name: 'Create key' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Keys 51', level: 1 })).toBeVisible();

  await search(KEY);
  if (phone) {
    // A key with no translations yet is Missing in Turkish, the language on screen.
    await page.getByRole('radio', { name: /^Missing/ }).check();
    await expect(card(KEY)).toContainText(SOURCE);
  } else {
    await expect(keyRow(KEY)).toBeVisible();
    await expect(cell(KEY, 'English')).toHaveText(SOURCE);
  }
  const stored = await keyDoc().get();
  expect(stored.get('translations.en')).toBe(SOURCE);
  // The placeholder is declared on create (lane G), the same as the old-UI golden path asserts.
  expect(stored.get('placeholders')).toEqual([{ name: 'name', type: 'string' }]);
});

test('4. bulk translates it with the modal defaults: {name} survives verbatim', async () => {
  if (phone) {
    // No hover on a phone: the card's own checkbox selects it.
    await card(KEY)
      .getByRole('checkbox', { name: `Select ${KEY}` })
      .check();
  } else {
    await keyRow(KEY).getByRole('checkbox').check();
  }
  await page
    .getByRole('region', { name: 'Bulk actions' })
    .getByRole('button', { name: /Translate/ })
    .click();
  const modal = page.getByRole('dialog', { name: 'Translate 1 key' });
  await expect(modal).toBeVisible();
  // Defaults (brief 3.1): the languages shown now, only missing cells, the project's engine order.
  await expect(modal.getByRole('radio', { name: /^Shown now/ })).toBeChecked();
  await expect(modal.getByRole('radio', { name: 'Only missing cells' })).toBeChecked();
  if (phone) {
    await expect(modal).toHaveAttribute('data-layout', 'bottom-sheet');
    // Docked to the bottom edge, full width, once its slide-in has finished.
    await expect
      .poll(async () => {
        const box = await modal.boundingBox();
        return [box?.width, Math.round((box?.y ?? 0) + (box?.height ?? 0))];
      })
      .toEqual([390, 844]);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    expect(await seriousAxeViolations(page, '[role="dialog"]')).toEqual([]);
    // The phone's "Shown now" is Turkish alone; All brings Spanish, which step 7 reads.
    await modal.getByRole('radio', { name: /^All/ }).check();
    await expect(modal.getByTestId('translate-summary')).toContainText('5 cells');
  }
  await modal.getByRole('button', { name: /^Translate \d+ cells?/ }).click();

  const result = page.getByRole('status', { name: 'Translation result' });
  await expect(result).toContainText('cells translated');
  if (phone) {
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await page.getByRole('radio', { name: /^To review/ }).check();
    await expect(card(KEY)).toContainText(fakeTranslation(SOURCE, 'tr'));
  } else {
    await expect(cell(KEY, 'Turkish')).toHaveText(fakeTranslation(SOURCE, 'tr'));
    await expect(cell(KEY, 'Spanish')).toHaveText(fakeTranslation(SOURCE, 'es'));
  }
  const stored = await keyDoc().get();
  expect(stored.get('translations.tr')).toBe('TR: Hello {name}');
  expect(stored.get('translations.es')).toBe('ES: Hello {name}');
  // Control: the fake engine was asked, for this key, by the shipped run.
  expect(engine.asked.map((r) => r.keyName)).toContain(KEY);
  await result.getByRole('button', { name: 'Dismiss' }).click();
});

test('5. marks tr reviewed', async () => {
  if (phone) {
    // The phone review list: language Turkish, the key's card, "Looks good".
    await search(KEY);
    await page.getByRole('button', { name: 'Looks good: ' + KEY }).click();
  } else {
    await keyRow(KEY)
      .getByRole('button', { name: `Open ${KEY}` })
      .click();
    const sheet = page.getByRole('dialog', { name: KEY });
    await expect(sheet).toBeVisible();
    // The sheet opens on the first target column, Turkish; Mark reviewed acts on that language.
    await expect(sheet.getByRole('region', { name: 'Turkish' })).toBeVisible();
    await expect(sheet.getByRole('textbox', { name: 'Turkish text' })).toHaveValue(
      fakeTranslation(SOURCE, 'tr'),
    );
    await sheet.getByRole('button', { name: 'Mark reviewed' }).click();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
  }
  await expect.poll(async () => (await keyDoc().get()).get('status.tr') as string).toBe('reviewed');
  // Only tr: es is still what the engine left.
  expect((await keyDoc().get()).get('status.es')).toBe('machine');
});

test('6. publishes with note "golden": the version goes up by one and the old one stays', async () => {
  await page.getByRole('banner').getByRole('link', { name: 'Publish' }).click();
  await expect(page).toHaveURL(new RegExp(`${BASE}/releases$`));
  await page.getByRole('button', { name: 'Review and publish' }).click();
  const sheet = page.getByRole('dialog', { name: 'Review and publish' });
  const next = SEEDED_VERSION + 1;
  await expect(sheet).toContainText(`This becomes v${String(next)}.`);
  await sheet.getByRole('textbox', { name: 'Release note' }).fill(NOTE);
  await sheet.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(sheet).toBeHidden();

  const first = history().getByRole('listitem').first();
  await expect(first).toContainText(`v${String(next)}`);
  await expect(first).toContainText(NOTE);
  await expect(first).toContainText('Live');
  await expect(
    history()
      .getByRole('listitem')
      .filter({ hasText: `v${String(SEEDED_VERSION)}` }),
  ).toBeVisible();
  const project = await adminDb().doc(`projects/${COBALT_PROJECT_ID}`).get();
  expect(project.get('publishedVersion')).toBe(next);
});

test('7. an app fetching the bundle gets test.golden.path in en, tr and es, exactly', async () => {
  const { manifest, locales } = await fetchLiveBundle(COBALT_PROJECT_ID);
  expect(manifest.version).toBe(SEEDED_VERSION + 1);
  expect(locales.en?.strings[KEY]).toBe(SOURCE);
  expect(locales.tr?.strings[KEY]).toBe(fakeTranslation(SOURCE, 'tr'));
  expect(locales.es?.strings[KEY]).toBe(fakeTranslation(SOURCE, 'es'));
});

test('8. rolls back to v3: a NEW version carries v3 content, and nothing is deleted', async () => {
  const before = await fetchLiveBundle(COBALT_PROJECT_ID);
  const target = SEEDED_VERSION;
  const created = SEEDED_VERSION + 2;
  await page.getByRole('button', { name: `More actions for v${String(target)}` }).click();
  await page.getByRole('menuitem', { name: `Roll back to v${String(target)}` }).click();
  const confirm = page.getByRole('dialog', { name: `Roll back to v${String(target)}?` });
  await confirm.getByRole('button', { name: `Roll back to v${String(target)}` }).click();
  await expect(confirm).toBeHidden();

  const first = history().getByRole('listitem').first();
  await expect(first).toContainText(`v${String(created)}`);
  await expect(first).toContainText('Live');
  await expect(
    history()
      .getByRole('listitem')
      .filter({ hasText: `v${String(created - 1)}` }),
  ).toBeVisible();

  const after = await fetchLiveBundle(COBALT_PROJECT_ID);
  expect(after.manifest.version).toBe(created);
  expect(after.locales.en?.strings[KEY]).toBeUndefined();
  expect(Object.keys(after.locales.en?.strings ?? {})).toHaveLength(50);
  // Control: the bundle before the rollback did carry the key.
  expect(before.locales.en?.strings[KEY]).toBe(SOURCE);

  expect((await keyDoc().get()).exists).toBe(true);
  const v4 = await fetch(
    `${bundleBaseUrl()}/bundles/${COBALT_PROJECT_ID}/${String(SEEDED_VERSION + 1)}/en.json`,
  );
  expect(v4.status).toBe(200);
  expect(((await v4.json()) as { strings: Record<string, string> }).strings[KEY]).toBe(SOURCE);
});

test('9. exports in the default format, and the file contains the key', async () => {
  await openSection('Import & Export');
  const download = page.waitForEvent('download');
  // XLSX is the default format; the button names it.
  await expect(page.getByRole('radio', { name: /^XLSX/ })).toBeChecked();
  await page.getByRole('button', { name: 'Download .xlsx' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.xlsx$/);
  const requireFromPanel = createRequire(resolve(process.cwd(), 'apps/panel/package.json'));
  const JSZip = requireFromPanel('jszip') as {
    loadAsync(
      data: Buffer,
    ): Promise<{ files: Record<string, { async(type: 'string'): Promise<string> }> }>;
  };
  const zip = await JSZip.loadAsync(readFileSync(await file.path()));
  const xml = (
    await Promise.all(
      Object.entries(zip.files)
        .filter(([name]) => name.endsWith('.xml'))
        .map(([, entry]) => entry.async('string')),
    )
  ).join('\n');
  expect(xml).toContain(KEY);
  expect(xml).toContain(SOURCE);
  // Control: the reader sees the seeded keys too.
  expect(xml).toContain('home.greeting');
});
