/**
 * Helpers for the v2 (redesign) specs: the flag, sign-in, theme, and the bulk-translate engine.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import {
  expect,
  type Browser,
  type BrowserContext,
  type Page,
  type Route,
  type TestInfo,
} from 'playwright/test';
import {
  CAN_TRANSLATE,
  type MtProvider,
  type TranslationProvider,
  type TranslationRequest,
  type TranslationResult,
  unavailableProvider,
} from '@locapush/shared';
import { COBALT_USER } from '../../scripts/fixtures/cobalt.mjs';
import { isPublishError } from '../../functions/src/publish/errors';
import type { CallerIdentity } from '../../functions/src/publish/membership';
import { assertProjectCapability } from '../../functions/src/workspaces/authorize';
import { isRunError } from '../../functions/src/runs/errors';
import { parseRunId, parseRunScope, runBulkTranslation } from '../../functions/src/runs/runs';
import { adminDb, fakeTranslation } from './emulator';

/**
 * A context for the redesigned UI, as every visitor gets it after the M7 cutover: by the BUILD
 * default (the cutover server runs with `VITE_UI_V2=true`, `support/servers.ts`), with the runtime
 * opt-in (`localStorage.tms_ui_v2`, `apps/panel/src/flags.ts`) REMOVED, so a v2 spec that passes
 * proves the default and not the opt-in. Also pins the theme.
 *
 * Before the cutover this set `tms_ui_v2 = '1'`; DECISIONS "M7 cutover" #4.
 *
 * The init script runs in every frame of the context, the Auth emulator's sign-in popup included,
 * where storage may be refused; the try/catch keeps that page alive.
 */
export async function useV2(context: BrowserContext, theme: 'light' | 'dark' = 'light') {
  await context.addInitScript((preference) => {
    try {
      window.localStorage.removeItem('tms_ui_v2');
      window.localStorage.setItem('tms_theme', preference);
    } catch {
      // Not the panel's origin.
    }
  }, theme);
}

/** The project's viewport is a phone's (the panel switches layouts below 1024 px). */
export function isPhone(testInfo: TestInfo): boolean {
  return (testInfo.project.use.viewport?.width ?? 1440) < 1024;
}

/** A browser context for a serial v2 spec: the project's viewport and base URL, no opt-in. */
export async function newV2Context(
  browser: Browser,
  testInfo: TestInfo,
  theme: 'light' | 'dark' = 'light',
): Promise<BrowserContext> {
  const use = testInfo.project.use;
  const context = await browser.newContext({
    ...(use.baseURL === undefined ? {} : { baseURL: use.baseURL }),
    viewport: use.viewport ?? { width: 1440, height: 900 },
    acceptDownloads: true,
    colorScheme: theme,
  });
  await useV2(context, theme);
  return context;
}

/** Sign in through the v2 sign-in page and the Auth emulator's account picker. Lands on Home. */
export async function signInV2(page: Page): Promise<void> {
  await page.goto('/signin');
  const button = page.getByRole('button', { name: /Google/ });
  await expect(button).toBeVisible();
  const popupPromise = page.waitForEvent('popup');
  await button.click();
  const popup = await popupPromise;
  await popup.waitForLoadState('domcontentloaded');
  const account = popup.locator('li').filter({ hasText: COBALT_USER.email }).first();
  await expect(account).toBeVisible();
  await account.click();
  await expect(page).toHaveURL(/\/w\/operator$/);
  // Control that this IS the redesign and not the old UI: the old UI has no workspace routes and
  // no "Main" navigation landmark.
  await expect(page.locator('[data-ui="v2"]').first()).toBeAttached();
}

/**
 * How far the PAGE scrolls sideways, in px (0 or less: it does not). Two scrollers count:
 *
 *   - the document (`scrollWidth` against `clientWidth`, which leaves out a vertical scrollbar);
 *   - the shell's `<main id="main">`. It is `overflow-auto` (Shell.tsx), so content wider than it
 *     scrolls INSIDE it and the document never grows: measured on 2026-11-09 (M7 gate), a 3000px
 *     block put into `<main>` left the document-only check at 0. Every shell page is drawn there,
 *     so a check on the document alone could not see a page that scrolls sideways.
 *
 * A table that scrolls inside its own box is in neither, which is what the brief allows. The
 * paired controls are in `e2e/v2-pages.spec.ts` ("the sideways-scroll check itself").
 */
export async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const main = document.getElementById('main');
    const inMain = main === null ? 0 : main.scrollWidth - main.clientWidth;
    return Math.max(root.scrollWidth - root.clientWidth, inMain);
  });
}

/** One of the copy lint's forbidden terms, as data a page can rebuild into a RegExp. */
interface Term {
  id: string;
  source: string;
  flags: string;
}

let termCache: Term[] | undefined;

/**
 * The copy lint's forbidden terms (`TERMS` in `scripts/check-copy.mjs`, brief 2.4 and 7.8), read
 * by RUNNING node on the module rather than importing it: Playwright compiles spec imports to
 * CommonJS and the script is an ES module. One list, so the screen check cannot drift from the
 * source check.
 */
function forbiddenTerms(): Term[] {
  if (termCache !== undefined) return termCache;
  const out = spawnSync(
    'node',
    [
      '--input-type=module',
      '-e',
      "import { TERMS } from './scripts/check-copy.mjs';" +
        'console.log(JSON.stringify(TERMS.map((t) => ({ id: t.id, source: t.re.source, flags: t.re.flags }))));',
    ],
    { encoding: 'utf8' },
  );
  if (out.status !== 0) throw new Error(`could not read TERMS:\n${out.stderr}`);
  const terms = JSON.parse(out.stdout) as Term[];
  if (terms.length < 10) throw new Error(`TERMS has ${String(terms.length)} entries; expected 12`);
  termCache = terms;
  return terms;
}

/**
 * Forbidden terms a person can see or hear on the page now: the rendered text (`innerText`, so
 * a collapsed "Technical details" block, which the brief allows, is not read) plus every
 * `aria-label`, `title`, `placeholder` and `alt`, and the document title. Each hit is
 * `term: "…context…"`.
 */
export async function forbiddenTermsOnScreen(page: Page): Promise<string[]> {
  return page.evaluate((terms) => {
    const texts = [document.title, document.body.innerText];
    for (const element of document.querySelectorAll(
      '[aria-label], [title], [placeholder], [alt]',
    )) {
      for (const name of ['aria-label', 'title', 'placeholder', 'alt']) {
        const value = element.getAttribute(name);
        if (value !== null && value !== '') texts.push(value);
      }
    }
    const hits: string[] = [];
    for (const term of terms) {
      const re = new RegExp(term.source, term.flags.replace('g', ''));
      for (const text of texts) {
        const match = re.exec(text);
        if (match === null) continue;
        const at = match.index;
        hits.push(
          `${term.id}: "${text.slice(Math.max(0, at - 40), at + 40).replace(/\s+/g, ' ')}"`,
        );
      }
    }
    return hits;
  }, forbiddenTerms());
}

const AXE = createRequire(resolve(process.cwd(), 'apps/panel/package.json')).resolve(
  'axe-core/axe.min.js',
);

interface AxeViolation {
  id: string;
  impact: string | null;
  help: string;
  nodes: { target: unknown[]; failureSummary?: string }[];
}

/**
 * axe-core's full default rule set; the serious and critical findings. With `within` (a CSS
 * selector), only that subtree is checked: an open modal, whose page behind sits under the scrim,
 * where every text would fail contrast against a colour nobody reads it on.
 */
export async function seriousAxeViolations(page: Page, within?: string): Promise<string[]> {
  // A sheet still fading in is translucent, and axe would measure its text against the scrim.
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((animation) => animation.finished)),
  );
  await page.addScriptTag({ path: AXE });
  const violations = await page.evaluate(async (selector) => {
    const axe = (
      window as unknown as {
        axe: { run: (ctx: Document | Element) => Promise<{ violations: unknown[] }> };
      }
    ).axe;
    const root = selector === undefined ? document : document.querySelector(selector);
    if (root === null) throw new Error(`axe: nothing matches ${String(selector)}`);
    return (await axe.run(root)).violations;
  }, within);
  return (violations as AxeViolation[])
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map(
      (v) =>
        `${v.impact ?? ''} ${v.id}: ${v.help} (${v.nodes
          .slice(0, 3)
          .map(
            (n) => `${JSON.stringify(n.target)} ${(n.failureSummary ?? '').replace(/\s+/g, ' ')}`,
          )
          .join(', ')})`,
    );
}

/* -------------------------------------------------------------------------- */
/* Bulk translate: the shipped server code, with a fake engine                */
/* -------------------------------------------------------------------------- */

/**
 * A run's engine, held in the test process.
 *
 * WHY THE RUN IS INTERCEPTED. No engine has a credential in any emulator, so the deployed
 * `runBulkTranslation` callable refuses every run with `no-engine` (DECISIONS M4 backend #12) —
 * correctly. M0 solved the same problem for the old UI by draining the queue with a fake engine
 * from the test process (DECISIONS M0 #7); this is that seam one level up. The panel's request for
 * `runBulkTranslation` is caught in the browser and answered by THE SHIPPED server function
 * (`functions/src/runs/runs.ts` `runBulkTranslation`) running here, after the same membership
 * check and parsing the callable does, with the engine factory replaced by a fake. Everything the
 * run writes — the run document, `mtQueue`, the cells, `previousValues`, `dirty` — is written by
 * production code into the same Firestore emulator the panel listens to. Nothing in `functions/`
 * gained a test path: a production build cannot fake a translation.
 *
 * `estimateTranslation`, `stopTranslationRun` and `undoTranslationRun` are NOT intercepted; they
 * run in the Functions emulator. Undo in particular is the real callable reading what the run wrote.
 *
 * The fake answers as `engine` (default `claude`, Cobalt's chain): `{locale}: {source}` verbatim,
 * so `{name}` survives only if the write-back keeps what the engine said. `hold()` makes it wait,
 * so a test can look at the progress dialog before the run finishes.
 */
export interface FakeRunEngine {
  /** Every request the fake engine was asked to translate. */
  asked: TranslationRequest[];
  /** Every `runBulkTranslation` payload the panel sent. */
  calls: unknown[];
  /** Make the engine wait until {@link release} is called. */
  hold(): void;
  release(): void;
}

function callerFromBearer(header: string | undefined): CallerIdentity | undefined {
  const token = header?.replace(/^Bearer /, '') ?? '';
  const payload = token.split('.')[1];
  if (payload === undefined) return undefined;
  // The Auth emulator's tokens are unsigned; the Functions emulator reads them the same way.
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
    user_id?: string;
    sub?: string;
    email?: string;
    email_verified?: boolean;
  };
  const uid = claims.user_id ?? claims.sub;
  if (uid === undefined) return undefined;
  return { uid, email: claims.email, emailVerified: claims.email_verified === true };
}

/** HTTP status per callable error code (the callable protocol's table, `firebase-functions`). */
const HTTP_STATUS: Record<string, number> = {
  'invalid-argument': 400,
  'failed-precondition': 400,
  'out-of-range': 400,
  unauthenticated: 401,
  'permission-denied': 403,
  'not-found': 404,
  'already-exists': 409,
  aborted: 409,
  'resource-exhausted': 429,
  internal: 500,
};

/**
 * An error as the callable protocol sends it, mapped the way `runs/callables.ts` `toHttpsError`
 * maps it: `{ error: { status, message, details: { reason } } }`. Written out here rather than
 * through `HttpsError` because `firebase-functions` is a dependency of `functions/`, not of the
 * root the e2e suite type-checks from.
 */
function callableError(error: unknown): { status: number; body: unknown } {
  let code = 'internal';
  let message = 'The translation could not be completed.';
  let details: unknown;
  if (isRunError(error)) {
    ({ code, message } = error);
    details = { reason: error.reason };
  } else if (isPublishError(error)) {
    ({ code, message } = error);
  }
  const status = code.toUpperCase().replace(/-/g, '_');
  return {
    status: HTTP_STATUS[code] ?? 500,
    body: { error: { status, message, ...(details === undefined ? {} : { details }) } },
  };
}

export async function interceptBulkTranslation(
  page: Page,
  engine: MtProvider = 'claude',
): Promise<FakeRunEngine> {
  let gate: Promise<void> | null = null;
  let open: () => void = () => undefined;
  const state: FakeRunEngine = {
    asked: [],
    calls: [],
    hold() {
      gate = new Promise((resolve) => {
        open = resolve;
      });
    },
    release() {
      open();
      gate = null;
    },
  };
  const provider: TranslationProvider = {
    name: engine,
    capabilities: () => Promise.resolve(CAN_TRANSLATE),
    async translate(requests) {
      state.asked.push(...requests);
      if (gate !== null) await gate;
      return requests.map((request): TranslationResult => ({
        keyName: request.keyName,
        targetLocale: request.targetLocale,
        text: fakeTranslation(request.sourceText, request.targetLocale),
      }));
    },
  };

  // One fake per page: a second call replaces the first (a later test switches engines).
  await page.unroute('**/runBulkTranslation');
  await page.route('**/runBulkTranslation', async (route: Route) => {
    const request = route.request();
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-allow-headers': 'authorization, content-type, x-firebase-appcheck',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    const data = (request.postDataJSON() as { data?: unknown }).data;
    state.calls.push(data);
    try {
      // The callable's own order (`runs/callables.ts`): authorize, then parse, then run.
      const projectId = (data as { projectId?: unknown }).projectId;
      if (typeof projectId !== 'string') throw new Error('A projectId is required.');
      const caller = await assertProjectCapability(
        adminDb(),
        projectId,
        callerFromBearer(request.headers().authorization),
        'editKeys',
      );
      const scope = parseRunScope(projectId, data);
      const runId = parseRunId(data);
      const result = await runBulkTranslation(
        {
          db: adminDb(),
          // Only the fake's engine is configured; any other engine in a chain is what it is in
          // every emulator, unavailable.
          provider: (name) =>
            name === engine ? provider : unavailableProvider(name, 'NOT_CONFIGURED_IN_E2E'),
          now: () => new Date(),
        },
        { ...scope, uid: caller.uid, ...(runId === undefined ? {} : { runId }) },
        { deadline: new Date(Date.now() + 60_000), marginMs: 1_000 },
      );
      await route.fulfill({ status: 200, headers: cors, json: { result } });
    } catch (error) {
      const refusal = callableError(error);
      await route.fulfill({ status: refusal.status, headers: cors, json: refusal.body });
    }
  });
  return state;
}
