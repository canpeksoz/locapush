/**
 * Bulk translate, end to end (brief section 7.5, the E2E list), on the redesigned Keys page.
 *
 * The run is the shipped `runBulkTranslation` with a fake engine (`interceptBulkTranslation`);
 * `estimateTranslation` and `undoTranslationRun` are the real callables in the Functions emulator.
 *
 * The four rows are the first four of the Missing tab in the seed (German is the only shown column
 * with holes): `errors.subtitle_09`, `home.title_00`, `home.title_45`, `onboarding.hint_18` — all
 * text keys, each missing exactly German among the shown columns (tr, es, de), so "Shown now, only
 * missing" is four German cells. Every expected number is read back from Firestore, not typed.
 */
import { expect, test, type Locator, type Page } from 'playwright/test';
import { COBALT_PROJECT_ID } from '../scripts/fixtures/cobalt.mjs';
import { adminDb, fakeTranslation } from './support/emulator';
import { resetCobalt } from './support/reset';
import {
  horizontalOverflow,
  interceptBulkTranslation,
  newV2Context,
  seriousAxeViolations,
  signInV2,
  type FakeRunEngine,
} from './support/v2';

const BASE = `/w/operator/p/${COBALT_PROJECT_ID}`;
const ROWS = ['errors.subtitle_09', 'home.title_00', 'home.title_45', 'onboarding.hint_18'];
const SHOWN = ['tr', 'es', 'de'];
const TARGETS = ['tr', 'es', 'de', 'fr', 'ar'];
const PLURAL_ROW = 'stats.habits_done';

test.describe.configure({ mode: 'serial' });

let page: Page;
let engine: FakeRunEngine;

test.beforeAll(async ({ browser }, testInfo) => {
  await resetCobalt();
  const context = await newV2Context(browser, testInfo);
  page = await context.newPage();
  engine = await interceptBulkTranslation(page);
  await signInV2(page);
});

test.afterAll(async () => {
  await page.context().close();
});

interface StoredKey {
  type: string;
  translations: Record<string, string>;
  status: Record<string, string>;
}

async function stored(name: string): Promise<StoredKey> {
  const doc = await adminDb().doc(`projects/${COBALT_PROJECT_ID}/keys/${name}`).get();
  return doc.data() as StoredKey;
}

/** Empty target cells of these keys in these locales, from Firestore. */
async function emptyCells(names: readonly string[], locales: readonly string[]) {
  const out: { key: string; locale: string }[] = [];
  for (const name of names) {
    const key = await stored(name);
    for (const locale of locales) {
      if ((key.translations[locale] ?? '') === '') out.push({ key: name, locale });
    }
  }
  return out;
}

function row(name: string): Locator {
  return page
    .getByRole('row')
    .filter({ has: page.getByRole('checkbox', { name: `Select ${name}` }) });
}

function germanCell(name: string): Locator {
  return row(name).getByRole('gridcell', { name: /^German:/ });
}

/** The topbar's unpublished figure: "N change(s) not published", 0 when it says nothing. */
async function pendingInTopbar(): Promise<number> {
  const text = await page.getByRole('banner').innerText();
  const match = /(\d+) changes? not published/.exec(text);
  return match === null ? 0 : Number(match[1]);
}

async function openKeys(): Promise<void> {
  await page.goto(`${BASE}/keys`);
  await expect(page.getByRole('heading', { name: /^Keys \d+$/, level: 1 })).toBeVisible();
}

/** Select rows from the Missing tab, where every row with a hole is on screen (no virtualisation). */
async function selectRows(names: readonly string[]): Promise<void> {
  await page.getByRole('radio', { name: /^Missing/ }).check();
  for (const name of names) await row(name).getByRole('checkbox').check();
  await expect(page.getByRole('region', { name: 'Bulk actions' })).toBeVisible();
}

function cells(n: number): string {
  return `${String(n)} ${n === 1 ? 'cell' : 'cells'}`;
}

/** Keys with unpublished changes, counted the way the topbar's query counts them. */
async function dirtyKeyCount(): Promise<number> {
  const snap = await adminDb()
    .collection(`projects/${COBALT_PROJECT_ID}/keys`)
    .where('dirty', '==', true)
    .count()
    .get();
  return snap.data().count;
}

async function openModal(keys: number): Promise<Locator> {
  await page
    .getByRole('region', { name: 'Bulk actions' })
    .getByRole('button', { name: /Translate/ })
    .click();
  const modal = page.getByRole('dialog', {
    name: `Translate ${String(keys)} ${keys === 1 ? 'key' : 'keys'}`,
  });
  await expect(modal).toBeVisible();
  return modal;
}

function translateButton(modal: Locator): Locator {
  return modal.getByRole('button', { name: /^Translate( \d+ cells?)?/ });
}

test.describe('desktop', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 1440) < 1024, 'The phone has its own below.');

  test('4 rows -> defaults -> counts match -> progress -> done bar -> dots -> Undo', async () => {
    await openKeys();
    const pendingBefore = await pendingInTopbar();
    const holes = await emptyCells(ROWS, SHOWN);
    // Control on the fixture: four holes, all German. If the seed moves, this says so first.
    expect(holes).toEqual(ROWS.map((key) => ({ key, locale: 'de' })));

    await selectRows(ROWS);
    const modal = await openModal(ROWS.length);
    await expect(modal.getByRole('radio', { name: /^Shown now · 3/ })).toBeChecked();
    await expect(modal.getByRole('radio', { name: 'Only missing cells' })).toBeChecked();
    await expect(modal.getByTestId('mode-count-missing')).toHaveText(cells(holes.length));
    await expect(modal.getByTestId('translate-summary')).toContainText(cells(holes.length));

    engine.hold();
    await translateButton(modal).click();
    const progress = page.getByRole('dialog', { name: `Translating ${cells(holes.length)}` });
    await expect(progress).toBeVisible();
    await expect(progress.getByRole('progressbar', { name: 'Translation progress' })).toBeVisible();
    await expect(progress).toContainText(`0 of ${String(holes.length)} done`);
    engine.release();

    const result = page.getByRole('status', { name: 'Translation result' });
    await expect(result.getByTestId('result-line')).toHaveText(`${cells(holes.length)} translated`);
    await expect(progress).toBeHidden();
    // The run sent exactly the four holes to the engine.
    expect(engine.asked.map((r) => `${r.keyName}/${r.targetLocale}`).sort()).toEqual(
      holes.map((h) => `${h.key}/${h.locale}`).sort(),
    );

    await page.getByRole('radio', { name: /^All/ }).check();
    for (const name of ROWS) {
      const cell = germanCell(name);
      await expect(cell).toHaveAccessibleName(/Just translated$/);
      await expect(cell.locator('[data-dot="just-translated"]')).toBeVisible();
      const key = await stored(name);
      await expect(cell).toContainText(fakeTranslation(key.translations.en ?? '', 'de'));
      expect(key.status.de).toBe('machine');
    }
    // Control: a cell the run did not touch has no dot.
    await expect(
      row(ROWS[0] ?? '').getByRole('gridcell', { name: /^Turkish:/ }),
    ).not.toHaveAccessibleName(/Just translated$/);

    // The topbar's figure counts KEYS (DECISIONS lane E #9); here 4 cells are 4 keys.
    await expect.poll(pendingInTopbar).toBe(pendingBefore + ROWS.length);

    await result.getByRole('button', { name: 'Undo' }).click();
    await expect(result).toBeHidden();
    for (const name of ROWS) {
      await expect(germanCell(name)).toHaveAccessibleName('German: not translated');
    }
    expect(await emptyCells(ROWS, SHOWN)).toEqual(holes);
    await expect.poll(pendingInTopbar).toBe(pendingBefore);
  });

  test('"Everything, including reviewed" disables Translate until the box is ticked', async () => {
    await openKeys();
    await selectRows(ROWS);
    const modal = await openModal(ROWS.length);
    await expect(translateButton(modal)).toBeEnabled();
    await modal.getByRole('radio', { name: 'Everything, including reviewed' }).check();
    await expect(translateButton(modal)).toBeDisabled();
    const box = modal.getByRole('checkbox', { name: /will be replaced/ });
    await box.check();
    await expect(translateButton(modal)).toBeEnabled();
    await box.uncheck();
    await expect(translateButton(modal)).toBeDisabled();
    await modal.getByRole('button', { name: 'Cancel' }).click();
    await expect(modal).toBeHidden();
  });

  test('Languages "All" counts with estimateTranslation; the topbar grows by KEYS', async () => {
    await openKeys();
    const holes = await emptyCells(ROWS, TARGETS);
    // More cells than keys, so the bar's unit (cells) and the topbar's (keys) are told apart.
    expect(holes.length).toBeGreaterThan(ROWS.length);
    const dirtyBefore = await dirtyKeyCount();
    const pendingBefore = await pendingInTopbar();
    expect(pendingBefore).toBe(dirtyBefore);
    await selectRows(ROWS);
    const modal = await openModal(ROWS.length);
    const shownCount = await modal.getByTestId('mode-count-missing').innerText();

    const estimate = page.waitForRequest('**/estimateTranslation');
    await modal.getByRole('radio', { name: /^All · 5/ }).check();
    const request = await estimate;
    expect((request.postDataJSON() as { data: { locales: unknown } }).data.locales).toBe('all');
    await expect(modal.getByTestId('mode-count-missing')).toHaveText(cells(holes.length));
    // Control: the figure moved, so it is not the Shown-now count left on screen.
    expect(shownCount).not.toBe(cells(holes.length));

    await translateButton(modal).click();
    const result = page.getByRole('status', { name: 'Translation result' });
    await expect(result.getByTestId('result-line')).toHaveText(`${cells(holes.length)} translated`);
    expect(await emptyCells(ROWS, TARGETS)).toEqual([]);
    await expect.poll(pendingInTopbar).toBe(pendingBefore + ROWS.length);
    expect(await dirtyKeyCount()).toBe(dirtyBefore + ROWS.length);
    await result.getByRole('button', { name: 'Dismiss' }).click();
  });

  test('a plural cell no engine can write is skipped: "N cells translated · M skipped"', async () => {
    await openKeys();
    const plural = await stored(PLURAL_ROW);
    expect(plural.type).toBe('plural');
    const textRow = 'paywall.caption_27';
    const holes = await emptyCells([textRow, PLURAL_ROW], SHOWN);
    expect(holes).toEqual([
      { key: textRow, locale: 'de' },
      { key: PLURAL_ROW, locale: 'de' },
    ]);

    await selectRows([textRow, PLURAL_ROW]);
    const modal = await openModal(2);
    // Google is a text engine; plurals need Claude. Google's credential cannot be seen from the
    // panel, so it is offered, and for this run the fake answers as Google.
    await modal.getByRole('button', { name: /^Engine for this run/ }).click();
    await page.getByRole('option', { name: /^Google/ }).click();
    await expect(modal.getByRole('status').filter({ hasText: 'plural forms' })).toContainText(
      '1 cell needs plural forms',
    );
    await expect(modal.getByTestId('mode-count-missing')).toHaveText(cells(1));

    const google = await interceptBulkTranslation(page, 'google');
    await translateButton(modal).click();
    const result = page.getByRole('status', { name: 'Translation result' });
    await expect(result.getByTestId('result-line')).toHaveText('1 cell translated · 1 skipped');
    expect(google.asked.map((r) => `${r.keyName}/${r.targetLocale}`)).toEqual([`${textRow}/de`]);
    expect((await stored(PLURAL_ROW)).translations.de ?? '').toBe('');
    expect((await stored(textRow)).translations.de).not.toBe('');
    await result.getByRole('button', { name: 'Dismiss' }).click();
    engine = await interceptBulkTranslation(page);
  });

  test('Review them opens focus mode on the run’s language with the translated key', async () => {
    await openKeys();
    const name = 'settings.footer_36';
    expect(await emptyCells([name], SHOWN)).toEqual([{ key: name, locale: 'de' }]);
    await selectRows([name]);
    const modal = await openModal(1);
    await translateButton(modal).click();
    const result = page.getByRole('status', { name: 'Translation result' });
    await expect(result.getByTestId('result-line')).toHaveText('1 cell translated');
    await result.getByRole('button', { name: 'Review them' }).click();

    await expect(page).toHaveURL(new RegExp(`${BASE}/keys/focus\\?locale=de$`));
    await expect(page.getByRole('button', { name: /^Language de German/ })).toBeVisible();
    await expect(
      page
        .getByRole('list', { name: 'Keys to review' })
        .getByRole('button', { name: new RegExp(`^${name} `) }),
    ).toBeVisible();
  });
});

test.describe('390 (item 7): the card list, selected with checkboxes, no hover', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 1440) >= 1024, 'Phone only.');

  /** A key's card in the phone list. */
  function card(name: string): Locator {
    return page
      .getByRole('list', { name: 'Keys' })
      .getByRole('listitem')
      .filter({ has: page.getByText(name, { exact: true }) });
  }

  /** The phone shows one language: German, the only shown column with holes in the seed. */
  async function showGermanMissing(): Promise<void> {
    await page.getByRole('button', { name: /^Language/ }).click();
    await page.getByRole('option', { name: 'de German' }).click();
    await page.getByRole('radio', { name: /^Missing/ }).check();
  }

  test('4 cards -> defaults -> counts match -> progress -> done bar -> dots -> Undo', async () => {
    await openKeys();
    // The phone's topbar has no room for the unpublished figure; the dirty keys are the record.
    const dirtyBefore = await dirtyKeyCount();
    const holes = await emptyCells(ROWS, ['de']);
    expect(holes).toEqual(ROWS.map((key) => ({ key, locale: 'de' })));
    await showGermanMissing();

    // Select mode from the header, then each card's checkbox.
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    for (const name of ROWS) {
      await card(name)
        .getByRole('checkbox', { name: `Select ${name}` })
        .check();
    }
    const bar = page.getByRole('region', { name: 'Bulk actions' });
    await expect(bar).toContainText(`${String(ROWS.length)} selected`);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    // Selected cards and the docked bar, the whole page: axe clean.
    expect(await seriousAxeViolations(page)).toEqual([]);

    await bar.getByRole('button', { name: /Translate/ }).click();
    const modal = page.getByRole('dialog', { name: `Translate ${String(ROWS.length)} keys` });
    await expect(modal).toHaveAttribute('data-layout', 'bottom-sheet');
    // "Shown now" on a phone is the one language on screen.
    await expect(modal.getByRole('radio', { name: /^Shown now · 1/ })).toBeChecked();
    await expect(modal.getByRole('radio', { name: 'Only missing cells' })).toBeChecked();
    await expect(modal.getByTestId('mode-count-missing')).toHaveText(cells(holes.length));
    await expect(modal.getByTestId('translate-summary')).toContainText(cells(holes.length));
    // The footer's action is on screen without scrolling sideways.
    await expect(translateButton(modal)).toBeInViewport();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    expect(await seriousAxeViolations(page, '[role="dialog"]')).toEqual([]);

    engine.hold();
    await translateButton(modal).click();
    const progress = page.getByRole('dialog', { name: `Translating ${cells(holes.length)}` });
    await expect(progress).toHaveAttribute('data-layout', 'bottom-sheet');
    await expect(progress.getByRole('progressbar', { name: 'Translation progress' })).toBeVisible();
    await expect(progress).toContainText(`0 of ${String(holes.length)} done`);
    await expect(
      progress.getByRole('button', { name: 'Keep working, notify me' }),
    ).toBeInViewport();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    engine.release();

    const result = page.getByRole('status', { name: 'Translation result' });
    await expect(result.getByTestId('result-line')).toHaveText(`${cells(holes.length)} translated`);
    await expect(progress).toBeHidden();
    // The result bar replaced the bulk bar and the selection.
    await expect(bar).toBeHidden();
    for (const button of ['Review them', 'Mark all reviewed', 'Undo', 'Dismiss']) {
      await expect(result.getByRole('button', { name: button })).toBeInViewport();
    }
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    expect(await seriousAxeViolations(page)).toEqual([]);
    expect(engine.asked.map((r) => `${r.keyName}/${r.targetLocale}`).sort()).toEqual(
      holes.map((h) => `${h.key}/${h.locale}`).sort(),
    );

    await page.getByRole('radio', { name: /^All/ }).check();
    for (const name of ROWS) {
      await expect(card(name).locator('[data-dot="just-translated"]')).toBeVisible();
      const key = await stored(name);
      await expect(card(name)).toContainText(fakeTranslation(key.translations.en ?? '', 'de'));
      expect(key.status.de).toBe('machine');
    }
    await expect.poll(dirtyKeyCount).toBe(dirtyBefore + ROWS.length);

    await result.getByRole('button', { name: 'Undo' }).click();
    await expect(result).toBeHidden();
    for (const name of ROWS) {
      await expect(card(name)).toContainText('Not translated');
      await expect(card(name).locator('[data-dot="just-translated"]')).toHaveCount(0);
    }
    expect(await emptyCells(ROWS, ['de'])).toEqual(holes);
    await expect.poll(dirtyKeyCount).toBe(dirtyBefore);
  });

  test('Mark reviewed from the phone bulk bar writes the language on screen only', async () => {
    await openKeys();
    // Turkish "To review" is the phone's opening view; pick its first two cards.
    const list = page.getByRole('list', { name: 'Keys' });
    await expect(page.getByRole('radio', { name: /^To review/ })).toBeChecked();
    await expect(list.getByRole('checkbox').nth(1)).toBeVisible();
    const names = await list
      .getByRole('checkbox')
      .evaluateAll((boxes) =>
        boxes
          .slice(0, 2)
          .map((box) => (box.getAttribute('aria-label') ?? '').replace(/^Select /, '')),
      );
    expect(names).toHaveLength(2);
    const before = await Promise.all(names.map(stored));
    for (const key of before) expect(['machine', 'outdated']).toContain(key.status.tr);

    for (const name of names) {
      await card(name)
        .getByRole('checkbox', { name: `Select ${name}` })
        .check();
    }
    await page
      .getByRole('region', { name: 'Bulk actions' })
      .getByRole('button', { name: 'Mark reviewed' })
      .click();
    await expect(page.getByRole('region', { name: 'Bulk actions' })).toBeHidden();
    for (const [i, name] of names.entries()) {
      await expect.poll(async () => (await stored(name)).status.tr).toBe('reviewed');
      // Control: Spanish was not reviewed with it.
      expect((await stored(name)).status.es).toBe(before[i]?.status.es);
    }
  });
});
