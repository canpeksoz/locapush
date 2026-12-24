/**
 * The golden path (brief section 7.3), against the OLD UI, on the Firebase emulator suite.
 *
 * Twice since the M7 cutover, by the project's `metadata.base` (`support/servers.ts`):
 *   - `desktop-1440`, base `''`: the old UI at `/`, on the rollback server, as it always ran;
 *   - `legacy-1440`, base `/legacy`: the old UI at `/legacy`, on the server whose default is the
 *     redesign, which is what production serves for two weeks after the cutover.
 * Every address the walk's page visits is recorded, and the last step holds them all under the base
 * (or, at `/`, all outside `/legacy`): each run is the other's control.
 *
 * add a key in the panel -> machine translate it -> review -> publish -> an app fetches it ->
 * roll back -> export. Every step is driven through the panel; the only things the test does from
 * outside the browser are what no button can do: drain the translation queue with a fake engine
 * (see `drainWithFakeEngine`), and fetch the bundle the way a phone does.
 *
 * The steps share one page and build on each other, so they run serially and a failed step stops
 * the rest — later steps would only report the first failure again.
 *
 * Starting state: `scripts/seed-cobalt.mjs` — Cobalt, 50 keys, v3 live, nothing unpublished.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Locator, type Page } from 'playwright/test';
import { COBALT_PROJECT_ID } from '../scripts/fixtures/cobalt.mjs';
import {
  adminDb,
  bundleBaseUrl,
  drainWithFakeEngine,
  fakeEngine,
  fakeTranslation,
  fetchLiveBundle,
} from './support/emulator';
import { resetCobalt } from './support/reset';
import { LEGACY, uiBaseOf } from './support/servers';
import { signIn } from './support/sign-in';

const KEY = 'test.golden.path';
const SOURCE = 'Hello {name}';
const NOTE = 'golden';
/** The version the seed leaves live. */
const SEEDED_VERSION = 3;

test.describe.configure({ mode: 'serial' });

let page: Page;
/** Where the old UI lives on this project's server: `''` or `/legacy`. */
let base: '' | typeof LEGACY = '';
/** Every address the main frame showed, client-side navigations included. */
const visited: string[] = [];

test.beforeAll(async ({ browser }, testInfo) => {
  // One emulator suite runs every spec file; each starts from the seed (`support/reset.ts`).
  await resetCobalt();
  base = uiBaseOf(testInfo.project.metadata);
  page = await browser.newPage();
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) visited.push(frame.url());
  });
});

test.afterAll(async () => {
  await page.close();
});

/** The grid row for one key. */
function keyRow(name: string): Locator {
  return page.getByRole('row').filter({ has: page.getByRole('button', { name, exact: true }) });
}

/** The release list on the Publish screen: the list right after its heading. */
function releaseHistory(): Locator {
  return page
    .getByRole('heading', { name: 'Release history' })
    .locator('xpath=following-sibling::ul[1]');
}

/**
 * Narrow the grid to the golden key. The grid is virtualised and sorted by name, so a key named
 * `test.*` sits below the fold of 51 rows and is simply not in the DOM until searched for.
 */
async function showOnly(name: string): Promise<void> {
  await page.getByRole('searchbox', { name: 'Search keys and translations' }).fill(name);
  await expect(keyRow(name)).toBeVisible();
}

/** One cell of a key's row, by column position among the locale columns (0 = source). */
function cell(name: string, column: number): Locator {
  // checkbox, key, then the source and the visible target locales.
  return keyRow(name)
    .getByRole('gridcell')
    .nth(2 + column);
}

test('1. signs in with the seeded @locapush.com account', async () => {
  await signIn(page, base);
  // Control: this IS the old UI, on either server.
  await expect(page.locator('[data-ui="v2"]')).toHaveCount(0);
});

test('negative: publishing with no changes is disabled, and the screen says why', async () => {
  await page.goto(`${base}/p/${COBALT_PROJECT_ID}/publish`);
  const button = page.getByRole('button', { name: `Publish v${String(SEEDED_VERSION + 1)}` });
  await expect(button).toBeVisible();
  await expect(button).toBeDisabled();
  await expect(
    page.getByText(`Nothing has changed since v${String(SEEDED_VERSION)}.`, { exact: false }),
  ).toBeVisible();
});

test('2. opens the seeded Cobalt project', async () => {
  await page.goto(`${base}/projects`);
  await page.getByText('Cobalt', { exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`:\\d+${base}/p/${COBALT_PROJECT_ID}/keys$`));
  await expect(page.getByText('50 keys match the current filters.')).toBeVisible();
});

test('3. adds test.golden.path with English "Hello {name}"', async () => {
  await page.getByRole('button', { name: /New key/ }).click();
  await page.getByRole('textbox', { name: 'Key name' }).fill(KEY);
  await page.getByRole('textbox', { name: /^Source text in / }).fill(SOURCE);
  await page.getByRole('button', { name: 'Create key', exact: true }).click();
  await expect(page.getByText('51 keys match the current filters.')).toBeVisible();

  await showOnly(KEY);
  // The placeholder is preserved: on screen and in the stored document.
  await expect(cell(KEY, 0)).toContainText(SOURCE);
  const stored = await adminDb().doc(`projects/${COBALT_PROJECT_ID}/keys/${KEY}`).get();
  expect(stored.get('translations.en')).toBe(SOURCE);
  // The create path declares the placeholders its source interpolates, as the drawer derives them.
  // This pinned `[]` until lane G fixed the create write; see docs/DECISIONS.md, M0 #9 and lane G.
  expect(stored.get('placeholders')).toEqual([{ name: 'name', type: 'string' }]);
});

test('4. machine translates it into tr and es, and {name} survives verbatim', async () => {
  // The old UI's way: select the row, then the bulk bar's Auto translate, for tr and es.
  await keyRow(KEY).getByRole('checkbox').check();
  await page
    .getByRole('region', { name: 'Bulk actions' })
    .getByRole('button', { name: /Auto translate/ })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Auto translate' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Clear all' }).click();
  await dialog.getByRole('checkbox', { name: 'Turkish' }).check();
  await dialog.getByRole('checkbox', { name: 'Spanish' }).check();
  await dialog.getByRole('button', { name: /^Translate \d+ cells?$/ }).click();

  // The callable has written the queue in the Functions emulator. Now the engine answers.
  await expect
    .poll(async () => {
      const queued = await adminDb()
        .collection(`projects/${COBALT_PROJECT_ID}/mtQueue`)
        .where('keyId', '==', KEY)
        .get();
      return queued.docs.map((doc) => doc.get('locale') as string).sort();
    })
    .toEqual(expect.arrayContaining(['es', 'tr']));
  const drained = await drainWithFakeEngine(COBALT_PROJECT_ID);
  expect(drained.drained).toBeGreaterThan(0);
  // Control: the fake really was the engine asked, for exactly this key.
  expect(fakeEngine.asked.map((r) => r.keyName)).toContain(KEY);

  await page.keyboard.press('Escape');
  await expect(cell(KEY, 1)).toContainText(fakeTranslation(SOURCE, 'tr'));
  await expect(cell(KEY, 2)).toContainText(fakeTranslation(SOURCE, 'es'));
  const stored = await adminDb().doc(`projects/${COBALT_PROJECT_ID}/keys/${KEY}`).get();
  expect(stored.get('translations.tr')).toBe('TR: Hello {name}');
  expect(stored.get('translations.es')).toBe('ES: Hello {name}');
});

test('5. marks tr reviewed', async () => {
  await keyRow(KEY).getByRole('button', { name: KEY, exact: true }).click();
  const drawer = page.getByRole('complementary', { name: `Key ${KEY}` });
  await expect(drawer).toBeVisible();
  await drawer
    .getByRole('group', { name: 'Locale shown in this drawer' })
    .getByRole('button', { name: 'Turkish', exact: true })
    .click();
  await drawer.getByRole('button', { name: 'Mark reviewed' }).click();
  await expect
    .poll(async () => {
      const doc = await adminDb().doc(`projects/${COBALT_PROJECT_ID}/keys/${KEY}`).get();
      return doc.get('status.tr') as string;
    })
    .toBe('reviewed');
  await drawer.getByRole('button', { name: 'Close key details' }).click();
  await expect(cell(KEY, 1)).toContainText('reviewed');
  // Only tr: es is still what the engine left.
  await expect(cell(KEY, 2)).toContainText('machine');
});

test('6. publishes with note "golden": the version goes up by one and the old one stays', async () => {
  await page
    .getByRole('navigation', { name: 'Project sections' })
    .getByRole('link', { name: 'Publish' })
    .click();
  const next = SEEDED_VERSION + 1;
  await page.getByRole('textbox', { name: 'What changed? (optional)' }).fill(NOTE);
  await page.getByRole('button', { name: `Publish v${String(next)}` }).click();

  const history = releaseHistory();
  await expect(history.getByRole('listitem').first()).toContainText(`v${String(next)}`);
  await expect(history.getByRole('listitem').first()).toContainText(NOTE);
  await expect(history.getByRole('listitem').first()).toContainText('Active');
  await expect(
    history.getByRole('listitem').filter({ hasText: `v${String(SEEDED_VERSION)}` }),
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
  const rollbackTarget = SEEDED_VERSION;
  const created = SEEDED_VERSION + 2;
  const row = releaseHistory()
    .getByRole('listitem')
    .filter({ hasText: `v${String(rollbackTarget)}` });
  await row
    .getByRole('button', { name: `Roll back to v${String(rollbackTarget)}` })
    .first()
    .click();
  await page
    .getByRole('button', { name: `Roll back to v${String(rollbackTarget)}`, exact: true })
    .last()
    .click();

  // Copy forward: v5 is new and live, v4 and v3 are both still listed.
  const history = releaseHistory();
  await expect(history.getByRole('listitem').first()).toContainText(`v${String(created)}`);
  await expect(history.getByRole('listitem').first()).toContainText('Active');
  await expect(
    history.getByRole('listitem').filter({ hasText: `v${String(created - 1)}` }),
  ).toBeVisible();

  // Apps would get v3's content under the new number...
  const after = await fetchLiveBundle(COBALT_PROJECT_ID);
  expect(after.manifest.version).toBe(created);
  expect(after.locales.en?.strings[KEY]).toBeUndefined();
  expect(Object.keys(after.locales.en?.strings ?? {})).toHaveLength(50);
  // ...control: the bundle before the rollback did carry the key, so its absence is the rollback.
  expect(before.locales.en?.strings[KEY]).toBe(SOURCE);

  // ...and nothing was deleted: the key is still in the project, v4's files are still served.
  const key = await adminDb().doc(`projects/${COBALT_PROJECT_ID}/keys/${KEY}`).get();
  expect(key.exists).toBe(true);
  const v4 = await fetch(
    `${bundleBaseUrl()}/bundles/${COBALT_PROJECT_ID}/${String(SEEDED_VERSION + 1)}/en.json`,
  );
  expect(v4.status).toBe(200);
  expect(((await v4.json()) as { strings: Record<string, string> }).strings[KEY]).toBe(SOURCE);
});

test('9. exports in the default format, and the file contains the key', async () => {
  await page
    .getByRole('navigation', { name: 'Project sections' })
    .getByRole('link', { name: 'Keys' })
    .click();
  await showOnly(KEY);
  // Then back to the whole grid, so the default scope ("current view") is every key.
  await page.getByRole('searchbox', { name: 'Search keys and translations' }).fill('');
  await expect(page.getByText('51 keys match the current filters.')).toBeVisible();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export translations' });
  await expect(dialog).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: /^Export [A-Z]+$/ }).click();
  const download = await downloadPromise;
  const path = await download.path();

  // XLSX is the default (`DEFAULT_EXPORT_FORMAT`). It is a zip, so read the sheet text out of it.
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
  const requireFromPanel = createRequire(resolve(process.cwd(), 'apps/panel/package.json'));
  const JSZip = requireFromPanel('jszip') as {
    loadAsync(
      data: Buffer,
    ): Promise<{ files: Record<string, { async(type: 'string'): Promise<string> }> }>;
  };
  const zip = await JSZip.loadAsync(readFileSync(path));
  const xml = (
    await Promise.all(
      Object.entries(zip.files)
        .filter(([name]) => name.endsWith('.xml'))
        .map(([, file]) => file.async('string')),
    )
  ).join('\n');
  expect(xml).toContain(KEY);
  expect(xml).toContain(SOURCE);
  // Control: the reader sees the seeded keys too, so a miss above is a miss and not a blind read.
  expect(xml).toContain('home.greeting');
});

test('10. every address the walk visited stayed in its UI', ({ baseURL }) => {
  const origin = new URL(baseURL ?? '').origin;
  const inLegacy = (url: string) =>
    url === `${origin}${LEGACY}` || url.startsWith(`${origin}${LEGACY}/`);
  // Liveness: the recorder saw the walk, the client-side tab clicks of steps 6 and 9 included.
  const paths = visited.map((url) => url.slice(origin.length));
  expect(paths.length).toBeGreaterThanOrEqual(5);
  expect(paths).toContainEqual(`${base}/p/${COBALT_PROJECT_ID}/publish`);
  expect(paths).toContainEqual(`${base}/p/${COBALT_PROJECT_ID}/keys`);
  expect(visited.every((url) => url.startsWith(origin))).toBe(true);
  if (base === LEGACY) {
    // Every Link, NavLink, Navigate and navigate() in the old UI resolved under the basename.
    expect(visited.filter((url) => !inLegacy(url))).toEqual([]);
  } else {
    // The control: at `/`, nothing ever reached `/legacy`, so the check above can tell them apart.
    expect(visited.filter(inLegacy)).toEqual([]);
  }
});
