/**
 * Every v2 page, in light and dark, at the project's viewport (1440x900 and 390x844): brief 7.7
 * and the section 8 "no horizontal scroll" item.
 *
 *   - axe-core (already a panel dependency, injected from its own file) finds no serious or
 *     critical violation;
 *   - the document is not wider than the viewport (`scrollWidth <= innerWidth`; tables scroll in
 *     their own box);
 *   - a screenshot is taken. With `TMS_E2E_SCREENSHOTS=1` it is written to `e2e/screenshots/` as
 *     the committed reference image; otherwise to the test output only. They are reference images,
 *     NOT pixel-compared: the pages print today's date and a time-of-day greeting, and CI renders
 *     fonts on Linux, so a pixel diff would fail on every run for reasons that are not regressions
 *     (docs/DECISIONS.md, Lane F).
 *
 * Every page is reached by URL after one sign-in per theme, against the seed (`resetCobalt`).
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type BrowserContext, type Page } from 'playwright/test';
import { COBALT_PROJECT_ID } from '../scripts/fixtures/cobalt.mjs';
import { resetCobalt } from './support/reset';
import {
  forbiddenTermsOnScreen,
  horizontalOverflow,
  newV2Context,
  seriousAxeViolations,
  signInV2,
} from './support/v2';

const BASE = `/w/operator/p/${COBALT_PROJECT_ID}`;

/** Every route of `apps/panel/src/v2/routes.tsx`, with what proves the page (not a fallback) is up. */
const PAGES: readonly { name: string; path: string; ready: (page: Page) => Promise<void> }[] = [
  { name: 'home', path: '/w/operator', ready: heading(/^Good (morning|afternoon|evening)/) },
  { name: 'team', path: '/w/operator/team', ready: heading('Team') },
  { name: 'billing', path: '/w/operator/billing', ready: heading('Billing & usage') },
  { name: 'overview', path: BASE, ready: heading('Overview') },
  { name: 'keys', path: `${BASE}/keys`, ready: heading('Keys 50') },
  { name: 'focus', path: `${BASE}/keys/focus?locale=tr`, ready: heading('Focus · Turkish') },
  { name: 'releases', path: `${BASE}/releases`, ready: heading('Releases') },
  { name: 'import-export', path: `${BASE}/import-export`, ready: heading('Import & Export') },
  { name: 'integrations', path: `${BASE}/integrations`, ready: heading('Integrations') },
  { name: 'settings-general', path: `${BASE}/settings/general`, ready: subheading('General') },
  {
    name: 'settings-languages',
    path: `${BASE}/settings/languages`,
    ready: subheading('Languages'),
  },
  {
    name: 'settings-auto-translation',
    path: `${BASE}/settings/auto-translation`,
    ready: subheading('Auto translation'),
  },
  {
    name: 'settings-danger-zone',
    path: `${BASE}/settings/danger-zone`,
    ready: subheading('Danger zone'),
  },
  { name: 'onboarding', path: `/onboarding/${COBALT_PROJECT_ID}`, ready: text(/^Step \d of 5$/) },
  { name: 'invite', path: '/invite/not-a-real-token', ready: text(/invite/i) },
];

/** A Settings sub page: the page's one `<h1>` is "Settings", the section is an `<h2>` (lane G). */
function subheading(name: string) {
  return async (page: Page) => {
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name, level: 2 }).first()).toBeVisible();
  };
}

function heading(name: string | RegExp) {
  return async (page: Page) => {
    await expect(page.getByRole('heading', { name, level: 1 }).first()).toBeVisible();
  };
}

function text(value: string | RegExp) {
  return async (page: Page) => {
    await expect(page.getByText(value).first()).toBeVisible();
  };
}

/** Wait until the page is settled: no skeleton announces itself and fonts are in. */
async function settle(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

// Not serial: one page failing must not hide the others. With one worker, a failure restarts the
// worker and the beforeAll hooks run again (reset, sign-in), so each page still starts clean.

test.beforeAll(async () => {
  await resetCobalt();
});

const writeBaselines = process.env.TMS_E2E_SCREENSHOTS === '1';

for (const theme of ['light', 'dark'] as const) {
  test.describe(theme, () => {
    let context: BrowserContext;

    test.beforeAll(async ({ browser }, testInfo) => {
      context = await newV2Context(browser, testInfo, theme);
      const page = await context.newPage();
      await signInV2(page);
      // The session lives in the context; the walk below opens its own page per target.
      await page.close();
    });

    test.afterAll(async () => {
      await context.close();
    });

    for (const target of PAGES) {
      test(`${target.name}: axe clean, no sideways scroll, screenshot`, async () => {
        const testInfo = test.info();
        // A page of its own, closed at the end (context.close() takes it on a failure). One page
        // walking all fifteen targets made thousands of dev-server module requests in one
        // renderer, and Chromium refused the last load with net::ERR_INSUFFICIENT_RESOURCES: a
        // blank page, twice on CI (runs 42736853203 and 42841801275, docs/backlog.md).
        const page = await context.newPage();
        await page.goto(target.path);
        await target.ready(page);
        await settle(page);
        // Control: the theme asked for is the theme painted.
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

        expect(await seriousAxeViolations(page)).toEqual([]);
        expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
        expect(await forbiddenTermsOnScreen(page)).toEqual([]);

        const width = String(testInfo.project.use.viewport?.width ?? 1440);
        const file = `${target.name}-${width}-${theme}.png`;
        const path = writeBaselines
          ? resolve(process.cwd(), 'e2e/screenshots', file)
          : testInfo.outputPath(file);
        mkdirSync(resolve(path, '..'), { recursive: true });
        await page.screenshot({ path, animations: 'disabled' });
        await page.close();
      });
    }
  });
}

test('signin (signed out): axe clean, no sideways scroll, screenshot', async ({
  browser,
}, testInfo) => {
  for (const theme of ['light', 'dark'] as const) {
    const context = await newV2Context(browser, testInfo, theme);
    const page = await context.newPage();
    await page.goto('/signin');
    await expect(page.getByRole('button', { name: /Google/ })).toBeVisible();
    await settle(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    expect(await seriousAxeViolations(page)).toEqual([]);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    expect(await forbiddenTermsOnScreen(page)).toEqual([]);
    const width = String(testInfo.project.use.viewport?.width ?? 1440);
    const file = `signin-${width}-${theme}.png`;
    const path = writeBaselines
      ? resolve(process.cwd(), 'e2e/screenshots', file)
      : testInfo.outputPath(file);
    mkdirSync(resolve(path, '..'), { recursive: true });
    await page.screenshot({ path, animations: 'disabled' });
    await context.close();
  }
});

/*
 * PAIRED CONTROLS for the sideways-scroll check (M7 gate, 2026-11-09). Every page above asserts an
 * ABSENCE ("no sideways scroll"); this proves the instrument sees the thing present. A block wider
 * than the viewport, put into the document and then into the shell's `<main>`, must be caught; the
 * same block inside a box that scrolls on its own (what a table does) must not. The second case is
 * the one a document-only check missed: `<main>` is `overflow-auto`, so it absorbed the overflow.
 */
test('the sideways-scroll check itself: catches a wide page, allows a box that scrolls', async ({
  browser,
}, testInfo) => {
  const context = await newV2Context(browser, testInfo);
  const page = await context.newPage();
  await signInV2(page);
  await page.goto(`${BASE}/keys`);
  await heading('Keys 50')(page);
  await settle(page);
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);

  const inject = (where: 'document' | 'main' | 'own-box') =>
    page.evaluate((at) => {
      const wide = document.createElement('div');
      wide.style.width = '3000px';
      wide.style.height = '1px';
      wide.style.flexShrink = '0';
      let added: HTMLElement = wide;
      if (at === 'own-box') {
        added = document.createElement('div');
        added.style.overflowX = 'auto';
        added.style.maxWidth = '100%';
        added.appendChild(wide);
      }
      added.dataset.m7Control = at;
      const main = document.getElementById('main');
      if (main === null) throw new Error('no <main id="main"> on this page');
      (at === 'document' ? document.body : main).appendChild(added);
    }, where);
  const documentOnly = () =>
    page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const clear = () =>
    page.evaluate(() => {
      for (const node of document.querySelectorAll('[data-m7-control]')) node.remove();
    });

  await inject('document');
  expect(await horizontalOverflow(page)).toBeGreaterThan(0);
  await clear();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);

  await inject('main');
  expect(await horizontalOverflow(page)).toBeGreaterThan(0);
  // Printed, not asserted: what the old document-only check reads for the same page.
  console.log(`document-only check with 3000px inside <main>: ${String(await documentOnly())}`);
  await clear();

  await inject('own-box');
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  await clear();
  await context.close();
});

/*
 * PAIRED CONTROL for the on-screen forbidden-term check (M7 gate): every page above asserts that
 * no term from `scripts/check-copy.mjs` is on screen. This proves the check reads what is shown:
 * a visible sentence, an `aria-label` and a `title` carrying a term are each caught, and the same
 * term inside a closed `<details>` (the brief's collapsed "Technical details") is not.
 */
test('the on-screen forbidden-term check itself: catches text and labels, not a closed details', async ({
  browser,
}, testInfo) => {
  const context = await newV2Context(browser, testInfo);
  const page = await context.newPage();
  await signInV2(page);
  await page.goto(`${BASE}/integrations`);
  await heading('Integrations')(page);
  await settle(page);
  expect(await forbiddenTermsOnScreen(page)).toEqual([]);

  const add = (html: string) =>
    page.evaluate((markup) => {
      const host = document.createElement('div');
      host.dataset.m7Control = 'terms';
      host.innerHTML = markup;
      document.getElementById('main')?.prepend(host);
    }, html);
  const clear = () =>
    page.evaluate(() => {
      for (const node of document.querySelectorAll('[data-m7-control]')) node.remove();
    });

  await add('<p>The key lives in Secret Manager.</p>');
  expect((await forbiddenTermsOnScreen(page)).join()).toContain('secret-manager');
  await clear();
  await add('<button type="button" aria-label="Restart the worker">x</button>');
  expect((await forbiddenTermsOnScreen(page)).join()).toContain('worker');
  await clear();
  await add('<span title="Unroutable cells">x</span>');
  expect((await forbiddenTermsOnScreen(page)).join()).toContain('unroutable');
  await clear();
  await add('<details><summary>Technical details</summary><p>functions:secrets:set</p></details>');
  expect(await forbiddenTermsOnScreen(page)).toEqual([]);
  await clear();
  await context.close();
});
