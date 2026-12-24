/**
 * Focus mode's ⌘↵ before the workspace role has loaded (ruling 2026-11-09 #1).
 *
 * Until the role is known ⌘↵ does nothing: no write, no move. Once it is, an editing role reviews
 * the cell and moves on. `J`/`K` only navigate and keep working throughout.
 *
 * THE ROLE IS HELD, NOT RACED. The M7 gate saw this case only by luck (pressed ~770 ms after the
 * goto, once in three runs). Here an init script puts a promise on `window.__tmsE2eHoldRole`,
 * which `useMyRole` awaits before reading in an emulator build (`apps/panel/src/lib/e2e-hold.ts`),
 * and the spec releases it when it chooses, so "before the role" is a state, not a timing.
 *
 * Paired: the press that must do nothing is followed, on the same page and the same key, by the
 * press after the release that must review — and the hold itself is shown to be holding (the
 * editor is not offered) before anything is asserted absent.
 */
import { expect, test, type Page } from 'playwright/test';
import { COBALT_PROJECT_ID } from '../scripts/fixtures/cobalt.mjs';
import { adminDb } from './support/emulator';
import { resetCobalt } from './support/reset';
import { newV2Context, signInV2 } from './support/v2';

const FOCUS = `/w/operator/p/${COBALT_PROJECT_ID}/keys/focus?locale=tr`;

test.describe.configure({ mode: 'serial' });

let page: Page;

test.beforeAll(async ({ browser }, testInfo) => {
  await resetCobalt();
  const context = await newV2Context(browser, testInfo);
  page = await context.newPage();
  // Signed in WITHOUT the hold: Home reads the role too, and the sign-in walk waits on it.
  await signInV2(page);
  // From the next navigation on, every page load holds the role read until the spec releases it.
  await page.addInitScript(() => {
    const holder = window as unknown as {
      __tmsE2eHoldRole?: Promise<void>;
      __tmsE2eReleaseRole?: () => void;
    };
    holder.__tmsE2eHoldRole = new Promise<void>((resolve) => {
      holder.__tmsE2eReleaseRole = resolve;
    });
  });
});

test.afterAll(async () => {
  await page.context().close();
});

async function statusOf(name: string): Promise<string> {
  const snapshot = await adminDb().doc(`projects/${COBALT_PROJECT_ID}/keys/${name}`).get();
  return snapshot.get('status.tr') as string;
}

test('⌘↵ does nothing before the role loads; J/K still move; after it loads ⌘↵ reviews', async () => {
  await page.goto(FOCUS);
  const queue = page.getByRole('list', { name: 'Keys to review' });
  await expect(queue).toBeVisible();
  // The key's own heading, inside <main> (the topbar's <h1> says "Focus · Turkish").
  const title = page.getByRole('main').getByRole('heading', { level: 1 });
  await expect(title).not.toHaveText('');
  const first = (await title.textContent()) ?? '';
  const review = page.getByRole('button', { name: 'Mark reviewed and next' });

  // The hold is holding: the page is up, the role is not, so the editor is not offered.
  expect(
    await page.evaluate(
      () => typeof (window as { __tmsE2eReleaseRole?: unknown }).__tmsE2eReleaseRole,
    ),
  ).toBe('function');
  await expect(review).toHaveCount(0);
  expect(await statusOf(first)).not.toBe('reviewed');

  await page.keyboard.press('ControlOrMeta+Enter');
  // Long enough for a write and a move to land had either happened (both are sub-second here).
  await page.waitForTimeout(1_500);
  await expect(title).toHaveText(first);
  expect(await statusOf(first)).not.toBe('reviewed');
  await expect(review).toHaveCount(0);

  // J and K only navigate: not held.
  await page.keyboard.press('j');
  await expect(title).not.toHaveText(first);
  const second = (await title.textContent()) ?? '';
  await page.keyboard.press('k');
  await expect(title).toHaveText(first);

  // The role arrives: the same key now reviews the cell and moves on.
  await page.evaluate(() => {
    (window as unknown as { __tmsE2eReleaseRole: () => void }).__tmsE2eReleaseRole();
  });
  await expect(review).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(() => statusOf(first)).toBe('reviewed');
  await expect(title).toHaveText(second);
});
