/**
 * Keyboard-only walkthrough of the Keys editor (brief 7.7): create key, edit, save, next cell,
 * open the key sheet, close it, open the command palette, publish.
 *
 * NO MOUSE after sign-in: every step is a key press, and every focus move is Tab/Shift+Tab until
 * the element is focused ({@link tabTo}), so a control that cannot be reached by keyboard fails
 * the walk instead of being clicked around. Sign-in goes through the Auth emulator's popup, which
 * stands in for Google and is not part of the panel.
 */
import { expect, test, type Locator, type Page } from 'playwright/test';
import { COBALT_PROJECT_ID } from '../scripts/fixtures/cobalt.mjs';
import { adminDb } from './support/emulator';
import { resetCobalt } from './support/reset';
import { newV2Context, signInV2 } from './support/v2';

const BASE = `/w/operator/p/${COBALT_PROJECT_ID}`;
const KEY = 'test.keyboard.walk';
const SOURCE = 'Walk {name}';
const TR = 'Yürü {name}';
const NOTE = 'keyboard';

test.describe.configure({ mode: 'serial' });

let page: Page;

test.beforeAll(async ({ browser }, testInfo) => {
  await resetCobalt();
  const context = await newV2Context(browser, testInfo);
  page = await context.newPage();
  await signInV2(page);
  await page.goto(`${BASE}/keys`);
  await expect(page.getByRole('heading', { name: 'Keys 50', level: 1 })).toBeVisible();
  // The heading can paint before the workspace role has loaded, and until it does the page acts as
  // a viewer (`useMyRole`): no New key button, and `N` is ignored. The toolbar draws New key only
  // for an editor, so this is the signal the shortcuts below may be pressed. Seen on CI: `N` pressed
  // straight after the heading opened nothing (20 s timeout), twice in a row.
  await expect(page.getByRole('button', { name: /^New key/ })).toBeVisible();
});

test.afterAll(async () => {
  await page.context().close();
});

async function isFocused(target: Locator): Promise<boolean> {
  return target.evaluate((element) => element === document.activeElement).catch(() => false);
}

/** Press Tab (or Shift+Tab) until `target` has focus; fail if it is not reached in `max` presses. */
async function tabTo(target: Locator, { back = false, max = 80 } = {}): Promise<void> {
  for (let i = 0; i < max; i += 1) {
    if (await isFocused(target)) return;
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
  }
  expect(await isFocused(target), `not reachable by ${back ? 'Shift+Tab' : 'Tab'}`).toBe(true);
}

function row(): Locator {
  return page
    .getByRole('row')
    .filter({ has: page.getByRole('checkbox', { name: `Select ${KEY}` }) });
}

function keyDoc() {
  return adminDb().doc(`projects/${COBALT_PROJECT_ID}/keys/${KEY}`);
}

test('N creates a key: name, Tab, source text, Enter', async () => {
  await page.keyboard.press('n');
  const dialog = page.getByRole('dialog', { name: 'New key' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Key' })).toBeFocused();
  await page.keyboard.type(KEY);
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('textbox', { name: 'English text' })).toBeFocused();
  await page.keyboard.type(SOURCE);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Keys 51', level: 1 })).toBeVisible();
  await expect
    .poll(async () => (await keyDoc().get()).get('translations.en') as string)
    .toBe(SOURCE);
});

test('/ searches; Tab reaches the Turkish cell; Enter edits; Tab saves and moves to the next cell', async () => {
  await page.keyboard.press('/');
  const search = page.getByRole('searchbox', { name: 'Search keys and translations' });
  await expect(search).toBeFocused();
  await page.keyboard.type(KEY);
  await expect(row()).toBeVisible();

  const turkish = row().getByRole('gridcell', { name: /^Turkish:/ });
  await tabTo(turkish);
  await page.keyboard.press('Enter');
  const editor = row().getByRole('textbox', { name: 'Turkish text' });
  await expect(editor).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(TR);
  // Tab: save this cell, open the next one (Spanish) for editing.
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await keyDoc().get()).get('translations.tr') as string).toBe(TR);
  await expect(row().getByRole('textbox', { name: 'Spanish text' })).toBeFocused();
  // Esc leaves the next cell unedited.
  await page.keyboard.press('Escape');
  await expect(row().getByRole('textbox', { name: 'Spanish text' })).toHaveCount(0);
  await expect(turkish).toHaveAccessibleName(`Turkish: ${TR}`);
});

test('the key sheet opens from the keyboard and Esc closes it, returning focus', async () => {
  const open = row().getByRole('button', { name: `Open ${KEY}` });
  await tabTo(open, { back: true });
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: KEY });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('textbox', { name: 'Turkish text' })).toHaveValue(TR);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(open).toBeFocused();
});

test('⌘K opens the palette; "Publish" + Enter goes to Releases; the keyboard publishes', async () => {
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog').filter({ has: page.getByRole('combobox') });
  await expect(palette).toBeVisible();
  await page.keyboard.type('Publish');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`${BASE}/releases$`));

  const review = page.getByRole('button', { name: 'Review and publish' });
  await expect(review).toBeEnabled();
  await tabTo(review);
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: 'Review and publish' });
  await expect(sheet).toBeVisible();
  await tabTo(sheet.getByRole('textbox', { name: 'Release note' }));
  await page.keyboard.type(NOTE);
  await tabTo(sheet.getByRole('button', { name: 'Publish', exact: true }));
  await page.keyboard.press('Enter');
  await expect(sheet).toBeHidden();

  const first = page.getByRole('list', { name: 'Release history' }).getByRole('listitem').first();
  await expect(first).toContainText('v4');
  await expect(first).toContainText(NOTE);
  const project = await adminDb().doc(`projects/${COBALT_PROJECT_ID}`).get();
  expect(project.get('publishedVersion')).toBe(4);
});

/*
 * The NEW shortcuts of brief section 8 that the walk above does not press (M7 gate, 2026-11-09):
 * `[`, `?`, `⌘P`, `T`, and Focus mode's `J`, `K`, `⌘↵`. `/` is in the walk. Still no mouse: a
 * page is reached by URL or by a key, a row by Tab and Space.
 */

test('[ collapses the sidebar to the rail and back', async () => {
  await page.goto(`${BASE}/keys`);
  await expect(page.getByRole('heading', { name: 'Keys 51', level: 1 })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav).not.toHaveAttribute('data-rail', 'true');
  await page.keyboard.press('[');
  await expect(nav).toHaveAttribute('data-rail', 'true');
  await page.keyboard.press('[');
  await expect(nav).not.toHaveAttribute('data-rail', 'true');
});

test('? opens the shortcuts sheet and Esc closes it', async () => {
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(sheet).toHaveCount(0);
  await page.keyboard.press('?');
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('Mark reviewed and next');
  // 2026-11-09: the two rows nothing handled are gone; their neighbours above are the control.
  await expect(sheet).toContainText('Next cell');
  await expect(sheet).not.toContainText('Select row');
  await expect(sheet).not.toContainText('Use suggestion');
  await expect(sheet).not.toContainText('⌥1');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});

test('⌘P goes from Keys to Releases and asks for the review sheet', async () => {
  await expect(page).toHaveURL(new RegExp(`${BASE}/keys$`));
  await page.keyboard.press('ControlOrMeta+p');
  // 2026-11-11: the shortcut is "Review and publish". The sheet itself opens only when there
  // is something to publish; the earlier test in this file has already published.
  await expect(page).toHaveURL(new RegExp(`${BASE}/releases\\?review=1$`));
  await expect(page.getByRole('button', { name: 'Review and publish' })).toBeVisible();
});

test('T opens bulk translate for the selected rows (Tab, Space to select)', async () => {
  await page.goto(`${BASE}/keys`);
  await expect(page.getByRole('heading', { name: 'Keys 51', level: 1 })).toBeVisible();
  // Wait for the table, not just the title: the topbar can read "Keys 51" from cached keys while
  // the page body is still a skeleton (project document pending), and `/` then has no search box
  // to focus. Measured 2026-11-09: the search text went nowhere, once in three runs.
  const search = page.getByRole('searchbox', { name: 'Search keys and translations' });
  await expect(search).toBeVisible();
  const translate = page.getByRole('dialog', { name: /^Translate \d+ keys?$/ });
  // Control: with nothing selected, T is not a command.
  await page.keyboard.press('t');
  await expect(translate).toHaveCount(0);

  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  await page.keyboard.type(KEY);
  await expect(row()).toBeVisible();
  const select = row().getByRole('checkbox', { name: `Select ${KEY}` });
  await tabTo(select);
  await page.keyboard.press('Space');
  await expect(select).toBeChecked();
  await expect(
    page.getByRole('region', { name: 'Bulk actions' }).getByText('1 selected'),
  ).toBeVisible();
  // The key cap the design draws on the button, visible, and out of the accessible name.
  const translateButton = page
    .getByRole('region', { name: 'Bulk actions' })
    .getByRole('button', { name: 'Translate', exact: true });
  await expect(translateButton.locator('kbd')).toHaveText('T');
  await expect(translateButton.locator('kbd')).toBeVisible();
  await page.keyboard.press('t');
  await expect(page.getByRole('dialog', { name: 'Translate 1 key' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(translate).toHaveCount(0);
});

test('Focus mode: J and K move through the queue, ⌘↵ marks reviewed and moves on', async () => {
  await page.goto(`${BASE}/keys/focus?locale=tr`);
  const queue = page.getByRole('list', { name: 'Keys to review' });
  await expect(queue).toBeVisible();
  // Wait until the page offers review: until the role has loaded, ⌘↵ does nothing (ruling
  // 2026-11-09 #1, `reviewAndNext` in FocusPage.tsx; before the ruling it moved on without
  // writing, seen once in three runs ~770 ms after the goto). That case has its own spec,
  // `v2-focus-role.spec.ts`, which holds the role instead of racing it.
  await expect(page.getByRole('button', { name: 'Mark reviewed and next' })).toBeVisible();
  // The key's own heading, inside <main> (the topbar's <h1> says "Focus · Turkish").
  const title = page.getByRole('main').getByRole('heading', { level: 1 });
  const first = (await title.textContent()) ?? '';
  expect(first).not.toBe('');
  await page.keyboard.press('j');
  await expect(title).not.toHaveText(first);
  const second = (await title.textContent()) ?? '';
  await page.keyboard.press('k');
  await expect(title).toHaveText(first);

  const statusOf = async (name: string) =>
    (await adminDb().doc(`projects/${COBALT_PROJECT_ID}/keys/${name}`).get()).get(
      'status.tr',
    ) as string;
  // Control: the cell is not reviewed before the key press.
  expect(await statusOf(first)).not.toBe('reviewed');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(() => statusOf(first)).toBe('reviewed');
  await expect(title).toHaveText(second);
});
