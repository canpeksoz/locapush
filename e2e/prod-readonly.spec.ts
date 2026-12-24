/**
 * The golden path, READ ONLY: what can be checked about a live project without changing it.
 *
 * Runs two ways, chosen by the Playwright project's `metadata.target`:
 *   - `production` (`pnpm test:e2e:prod`, `e2e/playwright.prod.config.ts`): the deployed panel, as
 *     the account saved by `pnpm e2e:prod:login`. No emulator, no seed, nothing written.
 *   - `emulator` (`pnpm test:e2e`, projects `readonly-1440` and `readonly-v2-1440`): the same steps
 *     against the seeded Cobalt, so the walk itself is exercised on every CI run and a selector that
 *     drifted fails here before it fails against production. The emulator run also rehearses the
 *     production session: it signs in once, keeps only the Auth IndexedDB, and runs the walk in a
 *     fresh guarded context built from that state, which is exactly what the login script hands over.
 *
 * And at two UIs, by `metadata.ui`, as production serves them since the M7 cutover: the redesign at
 * `/` by the build default (no `tms_ui_v2` opt-in in storage) and the old UI at `/legacy`. Against a
 * production that still runs the pre-cutover build, both walks fail at step 1 (that build serves
 * the old UI at `/` and has no `/legacy`); run them after the M7 hosting deploy (DEPLOY.md).
 *
 * READ ONLY IS STRUCTURAL. Every request goes through the write guard (`support/write-guard.ts`):
 * every Firestore write, every callable but `checkServing`/`estimateTranslation`, every Storage
 * upload is blocked before it leaves the browser, and every test fails if anything other than the
 * redesigned shell's own background writes was blocked. The steps below also press no button that
 * writes; the guard is what makes that a fact rather than a promise.
 *
 * Nothing is hard-coded about production's data: the project id is read from the URL, the key count
 * from the page, the live version from Releases, the known key from the published bundle.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type TestInfo,
} from 'playwright/test';
import { DEFAULT_BUNDLE_BASE_URL } from '@locapush/shared';
import { fetchBundle } from './support/bundle';
import { PROD_STATE_PATH, onlyAuth, productionPanelUrl, savedUsers } from './support/prod-target';
import { LEGACY } from './support/servers';
import { useV2 } from './support/v2';
import {
  describeBlocked,
  newGuardedContext,
  type GuardOptions,
  type WriteGuard,
} from './support/write-guard';

interface Target {
  production: boolean;
  v2: boolean;
}

function targetOf(testInfo: TestInfo): Target {
  const metadata = testInfo.project.metadata as { target?: unknown; ui?: unknown };
  if (metadata.target !== 'production' && metadata.target !== 'emulator') {
    throw new Error(`Project ${testInfo.project.name} sets no metadata.target.`);
  }
  return { production: metadata.target === 'production', v2: metadata.ui === 'v2' };
}

/** The seeded sample; name a real project of yours for a production walk. */
const PROJECT_NAME = process.env.TMS_E2E_PROJECT_NAME ?? 'Cobalt';

test.describe.configure({ mode: 'serial' });

type Session = Exclude<
  Exclude<Parameters<Browser['newContext']>[0], undefined>['storageState'],
  string | undefined
>;

let target: Target;
let context: BrowserContext;
let page: Page;
let guard: WriteGuard;
/** Read as the walk goes. */
let projectId = '';
let projectBase = '';
let liveVersion = 0;
let knownKey = '';

/**
 * The emulator's stand-in for `pnpm e2e:prod:login`: sign in once through the Auth emulator in an
 * unguarded context, keep what the login script keeps, and hand that over.
 */
async function emulatorSession(browser: Browser, baseURL: string): Promise<Session> {
  const { signIn } = await import('./support/sign-in');
  const warm = await browser.newContext({ baseURL });
  const signInPage = await warm.newPage();
  // Through the old UI at /legacy: one Auth session serves both UIs on the origin.
  await signIn(signInPage, LEGACY);
  const state = onlyAuth(await warm.storageState({ indexedDB: true }), new URL(baseURL).origin);
  await warm.close();
  expect(savedUsers(state)).toBeGreaterThan(0);
  return state;
}

function productionSession(): Session {
  let raw: string;
  try {
    raw = readFileSync(PROD_STATE_PATH, 'utf8');
  } catch {
    throw new Error(`No saved session at ${PROD_STATE_PATH}. Run \`pnpm e2e:prod:login\` first.`);
  }
  const state = JSON.parse(raw) as Session;
  if (savedUsers(state) === 0) {
    throw new Error(`${PROD_STATE_PATH} signs nobody in. Run \`pnpm e2e:prod:login\` again.`);
  }
  return state;
}

test.beforeAll(async ({ browser }, testInfo) => {
  target = targetOf(testInfo);
  const baseURL = target.production ? productionPanelUrl() : testInfo.project.use.baseURL;
  if (baseURL === undefined) throw new Error('No baseURL.');
  const session = target.production ? productionSession() : await emulatorSession(browser, baseURL);
  const options: GuardOptions = target.production
    ? {}
    : {
        functionsOrigins: [`http://127.0.0.1:${process.env.TMS_E2E_FUNCTIONS_PORT ?? ''}`],
        // The Vite dev server's hot-reload socket. Production has none.
        websocketOrigins: [new URL(baseURL).origin],
      };
  ({ context, guard } = await newGuardedContext(
    browser,
    {
      baseURL,
      storageState: session,
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
    },
    options,
  ));
  if (target.v2) {
    await useV2(context);
  } else {
    // No opt-in either way: since the cutover the old UI is chosen by its address, `/legacy`.
    await context.addInitScript(() => {
      try {
        window.localStorage.removeItem('tms_ui_v2');
      } catch {
        // Not the panel's origin.
      }
    });
  }
  page = await context.newPage();
});

// The read-only promise, checked after every step.
test.afterEach(() => {
  expect(guard.unexpected(), describeBlocked(guard.unexpected())).toEqual([]);
});

test.afterAll(async () => {
  await context.close();
});

/* -------------------------------------------------------------------------- */

/** Rows of the keys grid, both UIs: each carries a "Select <key>" checkbox. */
function keyRows(): Locator {
  return page
    .getByRole('row')
    .filter({ has: page.getByRole('checkbox', { name: /^Select (?!all)/ }) });
}

function keyRow(name: string): Locator {
  return page
    .getByRole('row')
    .filter({ has: page.getByRole('checkbox', { name: `Select ${name}`, exact: true }) });
}

async function search(text: string): Promise<void> {
  await page.getByRole('searchbox', { name: 'Search keys and translations' }).fill(text);
}

function parseCount(text: string): number {
  return Number(text.replace(/,/g, ''));
}

async function openKeys(): Promise<void> {
  if (target.v2) {
    await page.goto(`${projectBase}/keys`);
  } else {
    await page.goto(`${LEGACY}/p/${projectId}/keys`);
  }
  await expect(keyRows().first()).toBeVisible({ timeout: 60_000 });
}

/* -------------------------------------------------------------------------- */

test('1. signed in, and the project list shows the project', async () => {
  await page.goto(target.v2 ? '/' : `${LEGACY}/`);
  if (target.v2) {
    await expect(page).toHaveURL(/\/w\/[^/]+$/, { timeout: 30_000 });
    await expect(page.locator('[data-ui="v2"]').first()).toBeAttached();
    await expect(
      page.getByRole('main').getByRole('link', { name: PROJECT_NAME, exact: true }),
    ).toBeVisible();
  } else {
    await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible({
      timeout: 30_000,
    });
    // Control: this IS the old UI, not the redesign the build serves at `/`.
    await expect(page.locator('[data-ui="v2"]')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${LEGACY}/projects$`));
    await expect(page.getByText(PROJECT_NAME, { exact: true }).first()).toBeVisible();
  }
});

test('2. opens it: the keys grid loads, and its two counts agree', async () => {
  if (target.v2) {
    await page.getByRole('main').getByRole('link', { name: PROJECT_NAME, exact: true }).click();
    await expect(page).toHaveURL(/\/w\/[^/]+\/p\/[^/]+$/);
    const match = /\/w\/([^/]+)\/p\/([^/]+)$/.exec(new URL(page.url()).pathname);
    projectId = match?.[2] ?? '';
    projectBase = `/w/${match?.[1] ?? ''}/p/${projectId}`;
    await openKeys();
    // The topbar says "Keys N"; the table's footer says "N keys" (or "M of N keys" on a tab).
    const heading = page.getByRole('heading', { level: 1, name: /^Keys [\d,]+$/ });
    await expect(heading).toBeVisible();
    const topbar = parseCount(((await heading.textContent()) ?? '').replace(/^Keys /, ''));
    const footer = page.getByText(/^(?:[\d,]+ of )?[\d,]+ keys$/);
    await expect(footer).toBeVisible();
    const footerTotal = parseCount(
      /([\d,]+) keys$/.exec((await footer.textContent()) ?? '')?.[1] ?? 'NaN',
    );
    expect(topbar).toBeGreaterThan(0);
    expect(footerTotal).toBe(topbar);
    testInfo().annotations.push({ type: 'keys', description: String(topbar) });
  } else {
    await page.getByText(PROJECT_NAME, { exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`${LEGACY}/p/[^/]+/keys$`));
    projectId = /\/p\/([^/]+)\/keys$/.exec(new URL(page.url()).pathname)?.[1] ?? '';
    await expect(keyRows().first()).toBeVisible({ timeout: 60_000 });
    const summary = page.getByText(/^[\d,]+ keys match the current filters\.$/);
    await expect(summary).toBeVisible();
    const count = parseCount(/^([\d,]+)/.exec((await summary.textContent()) ?? '')?.[1] ?? 'NaN');
    // The grid declares its own row count: every key row plus the header row.
    const rowCount = Number(
      await page.getByRole('grid', { name: 'Translation keys' }).getAttribute('aria-rowcount'),
    );
    expect(count).toBeGreaterThan(0);
    expect(rowCount - 1).toBe(count);
    testInfo().annotations.push({ type: 'keys', description: String(count) });
  }
  expect(projectId).not.toBe('');
});

test('3. a key with placeholders shows them', async () => {
  await search('{');
  const rows = keyRows();
  await expect(rows.first()).toBeVisible();
  // The first row on screen whose text interpolates a `{name}`.
  let name = '';
  let rowText = '';
  for (let i = 0; i < Math.min(await rows.count(), 20); i += 1) {
    const text = (await rows.nth(i).innerText()).replace(/\s+/g, ' ');
    if (/\{[A-Za-z_]\w*\}/.test(text)) {
      const label = await rows
        .nth(i)
        .getByRole('checkbox', { name: /^Select / })
        .getAttribute('aria-label');
      name = (label ?? '').replace(/^Select /, '');
      rowText = text;
      break;
    }
  }
  expect(name, 'no key on screen interpolates a {placeholder}').not.toBe('');

  let panel: Locator;
  if (target.v2) {
    await keyRow(name)
      .getByRole('button', { name: `Open ${name}`, exact: true })
      .click();
    panel = page.getByRole('dialog', { name });
  } else {
    await keyRow(name).getByRole('button', { name, exact: true }).click();
    panel = page.getByRole('complementary', { name: `Key ${name}` });
  }
  await expect(panel).toBeVisible();
  const list = panel
    .getByText('Placeholders', { exact: true })
    .locator('xpath=following-sibling::div[1]');
  await expect(list).toContainText('{');
  const shown = [...(await list.innerText()).matchAll(/\{([A-Za-z_]\w*)\}/g)].map((m) => m[1]);
  expect(shown.length).toBeGreaterThan(0);
  // What the panel lists is what the row's text interpolates.
  expect(shown.some((placeholder) => rowText.includes(`{${String(placeholder)}}`))).toBe(true);
  if (target.v2) {
    await page.keyboard.press('Escape');
  } else {
    await panel.getByRole('button', { name: 'Close key details' }).click();
  }
  await expect(panel).toBeHidden();
  await search('');
});

test('4. Releases shows the live version and the history', async () => {
  let history: Locator;
  let live: Locator;
  if (target.v2) {
    await page.goto(`${projectBase}/releases`);
    history = page.getByRole('list', { name: 'Release history' });
    live = history.getByRole('listitem').filter({ hasText: 'Live' });
  } else {
    await page.goto(`${LEGACY}/p/${projectId}/publish`);
    history = page
      .getByRole('heading', { name: 'Release history' })
      .locator('xpath=following-sibling::ul[1]');
    live = history.getByRole('listitem').filter({ hasText: 'Active' });
  }
  await expect(live).toHaveCount(1, { timeout: 30_000 });
  liveVersion = Number(/\bv(\d+)\b/.exec(await live.innerText())?.[1] ?? 'NaN');
  expect(liveVersion).toBeGreaterThan(0);
  // A project at vN has N releases (a rollback is a new version); every one is listed.
  const listed = await history.getByRole('listitem').count();
  expect(listed).toBeGreaterThanOrEqual(Math.min(liveVersion, 2));
  testInfo().annotations.push({ type: 'live version', description: `v${String(liveVersion)}` });
});

test('negative: publish is never pressed; disabled with its reason when nothing changed', async () => {
  const button = target.v2
    ? page.getByRole('button', { name: 'Review and publish' })
    : page.getByRole('button', { name: `Publish v${String(liveVersion + 1)}` });
  await expect(button).toBeVisible();
  if (await button.isDisabled()) {
    await expect(
      page.getByText(
        target.v2
          ? `No changes since v${String(liveVersion)}.`
          : `Nothing has changed since v${String(liveVersion)}.`,
        { exact: !target.v2 ? false : true },
      ),
    ).toBeVisible();
  } else {
    // There are unpublished changes. The button exists; it is not pressed.
    testInfo().annotations.push({ type: 'publish', description: 'enabled (unpublished changes)' });
  }
});

test('5. the published bundle, fetched like the SDK, is the live version and carries en', async () => {
  const root = target.production
    ? DEFAULT_BUNDLE_BASE_URL
    : (await import('./support/emulator')).bundleBaseUrl();
  const { manifest, locales } = await fetchBundle(root, projectId, ['en']);
  expect(manifest.version).toBe(liveVersion);
  const strings = locales.en?.strings ?? {};
  const names = Object.keys(strings).sort();
  expect(names.length).toBeGreaterThan(0);
  knownKey = names[0] ?? '';
  expect(typeof strings[knownKey]).toBe('string');

  // And the panel shows that key.
  await openKeys();
  await search(knownKey);
  await expect(keyRow(knownKey)).toBeVisible();
  await search('');
});

test('6. export renders a file in the browser, and it holds the known key', async () => {
  const download = page.waitForEvent('download');
  if (target.v2) {
    await page.goto(`${projectBase}/import-export`);
    await expect(page.getByRole('radio', { name: /^XLSX/ })).toBeChecked();
    await page.getByRole('button', { name: 'Download .xlsx' }).click();
  } else {
    await expect(page.getByText(/^[\d,]+ keys match the current filters\.$/)).toBeVisible();
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export translations' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: /^Export [A-Z]+$/ }).click();
  }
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
        .filter(([entry]) => entry.endsWith('.xml'))
        .map(([, entry]) => entry.async('string')),
    )
  ).join('\n');
  expect(knownKey).not.toBe('');
  expect(xml).toContain(knownKey);
});

test('7. the guard saw the page and blocked only what it should', async () => {
  // Liveness: the guard is on the route (every step above loaded through it).
  if (target.v2) {
    // The redesigned shell stamps `lastActiveAt` on every load. Seeing it decoded, named and
    // blocked is the control that the guard reads Firestore's write stream at all: a guard that
    // could not would report "nothing blocked" for a page that wrote.
    await expect
      .poll(() => guard.passive().flatMap((entry) => entry.documents ?? []), { timeout: 30_000 })
      .toContainEqual(expect.stringMatching(/^workspaces\/[^/]+\/members\/[^/]+$/));
    expect(guard.inspectedWriteBodies()).toBeGreaterThan(0);
  }
  // Every distinct background write the guard stopped, for the report.
  const passive = [...new Set(describeBlocked(guard.passive()).split('\n'))].filter(Boolean);
  if (passive.length > 0) {
    testInfo().annotations.push({
      type: 'blocked background writes',
      description: passive.join('\n'),
    });
  }
  expect(guard.unexpected()).toEqual([]);
});

/** The running test's info, for annotations. */
function testInfo(): TestInfo {
  return test.info();
}
