/**
 * Cold-load measurement for the Keys page (brief section 8: "opens with 544 keys and 52 locales
 * in under 2 s on a cold load, measured with Playwright"), shared by `e2e/v2-cold-load.spec.ts`
 * (a synthetic Cobalt-sized project) and `e2e/v2-cold-load-real.spec.ts` (the real export).
 *
 * WHAT IS TIMED, AND AGAINST WHICH BUILD (M7 gate, 2026-11-09). The budget is held on the
 * BUNDLED panel, because that is what a person loads. Until now the synthetic spec timed the Vite
 * DEV server: 226 unbundled module requests before the app could start. GitHub CI's first run
 * (42575950873) read 4898 ms there, with `lastScriptEnd` at 2405 ms, i.e. half the budget spent
 * fetching modules no user ever fetches. Item 8 already measured both servers on the real export
 * (DECISIONS, Item 8 #6: dev 1317 ms, bundled 900 ms); the dev-server number is still printed
 * here as a diagnostic, but the assertion is on the bundled build.
 *
 * THE BUNDLED BUILD is `vite build --mode development` with `NODE_ENV=production`: bundled,
 * minified, production React, with only `.env.development`'s emulator switch on so it can reach
 * this emulator suite (Item 8 #6). It is built into `test-results/`, never into
 * `apps/panel/dist`, never deployed, and served by `vite preview` on the port above both dev servers (`support/servers.ts`).
 *
 * THE METHOD is Lane F's (DECISIONS, Lane F #9): one context signs in, ONLY its Auth IndexedDB is
 * carried to a fresh context per run (empty HTTP cache, no app state, no Firestore multi-tab
 * lease), and the clock runs from `page.goto` to the heading reading "Keys <count>" AND the first
 * key row painted. Several runs; the median is held to the budget and the max printed beside it.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, type Browser, type BrowserContext } from 'playwright/test';
import { watchColdLoad, type Phases } from './cold-load-phases';
import { OLD_DEFAULT_PORT } from './servers';
import { signInV2, useV2 } from './v2';

export const BUDGET_MS = 2_000;
export const VIEWPORT = { width: 1440, height: 900 };

export type Session = Awaited<ReturnType<BrowserContext['storageState']>>;

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : Math.round(((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2);
}

/** Sign in at `baseURL` and keep only the Auth database (Lane F #9: never Firestore's lease). */
export async function signedInSession(
  browser: Browser,
  baseURL: string,
): Promise<{ session: Session; uid: string }> {
  const warm = await browser.newContext({ baseURL, viewport: VIEWPORT });
  await useV2(warm);
  const page = await warm.newPage();
  await signInV2(page);
  const uid = await page.evaluate(async () => {
    const request = indexedDB.open('firebaseLocalStorageDb');
    const db = await new Promise<IDBDatabase>((done, fail) => {
      request.onsuccess = () => {
        done(request.result);
      };
      request.onerror = () => {
        fail(request.error ?? new Error('indexedDB'));
      };
    });
    const rows = await new Promise<{ value: { uid: string } }[]>((done, fail) => {
      const all = db
        .transaction('firebaseLocalStorage')
        .objectStore('firebaseLocalStorage')
        .getAll();
      all.onsuccess = () => {
        done(all.result as { value: { uid: string } }[]);
      };
      all.onerror = () => {
        fail(all.error ?? new Error('getAll'));
      };
    });
    return rows[0]?.value.uid ?? '';
  });
  const full = await warm.storageState({ indexedDB: true });
  await warm.close();
  const session = {
    ...full,
    origins: full.origins.map((origin) => ({
      ...origin,
      indexedDB: ((origin as { indexedDB?: { name: string }[] }).indexedDB ?? []).filter(
        (db) => db.name === 'firebaseLocalStorageDb',
      ),
    })),
  } as Session;
  return { session, uid };
}

/** One timed cold load per run, each in a fresh context; also how many scripts it fetched. */
export async function coldLoads(
  browser: Browser,
  baseURL: string,
  session: Session,
  path: string,
  keyCount: number,
  runs: number,
): Promise<{ times: number[]; scripts: number[]; phases: Phases[] }> {
  const times: number[] = [];
  const scripts: number[] = [];
  const phases: Phases[] = [];
  for (let run = 0; run < runs; run += 1) {
    const cold = await browser.newContext({ baseURL, viewport: VIEWPORT, storageState: session });
    await useV2(cold);
    const page = await cold.newPage();
    // The phase breakdown (`./cold-load-phases.ts`): observes only, attached before navigating.
    const watch = await watchColdLoad(page, await cold.newCDPSession(page));
    const started = Date.now();
    // `commit`, not the default `load`: the clock must not wait on the load event to start looking.
    await page.goto(path, { waitUntil: 'commit' });
    /*
     * WHAT STOPS THE CLOCK: the page itself, checked on EVERY animation frame (`polling: 'raf'`).
     * Until 2026-11-09 the clock stopped when `expect(...).toBeVisible()` first SAW the heading,
     * and that assertion retries on a backoff (0, 20, 50, 100, 100, then every 500 ms;
     * `retryWithProgressAndBackoff` in playwright-core 1.63.0): a load that finished at 1.3 s was
     * read at the next retry, up to half a second later. Locally every run read 912-921 ms while
     * the page had both on screen at 683-834 ms (`support/cold-load-phases.ts`); on CI run
     * 42600192006 the page had them at 2147-2787 ms and the assertion read 2348-3017 ms, 89 to
     * 479 ms late. That error only ever ADDED time; removing it does not move the budget. The condition
     * is the one the assertions below make, read from the DOM: an h1 reading exactly
     * "Keys <count>" and a KEY row's checkbox (not the header's "Select all keys shown"), visible.
     */
    await page.waitForFunction(
      (heading) => {
        const headed = [...document.querySelectorAll('h1')].some(
          (h1) => h1.textContent.trim() === heading && h1.checkVisibility(),
        );
        if (!headed) return false;
        const box = document.querySelector(
          '[role="row"] input[type="checkbox"][aria-label^="Select "]:not([aria-label="Select all keys shown"])',
        );
        return box !== null && box.checkVisibility();
      },
      `Keys ${String(keyCount)}`,
      { polling: 'raf', timeout: 30_000 },
    );
    const observed = Date.now() - started;
    // The same two facts through the accessibility tree, untimed: the controls on the condition
    // above, so a DOM check that drifted from what a person (and the old assertion) sees fails here.
    await expect(
      page.getByRole('heading', { name: `Keys ${String(keyCount)}`, level: 1 }),
    ).toBeVisible();
    await expect(
      page
        .getByRole('row')
        .filter({ has: page.getByRole('checkbox', { name: /^Select (?!all keys shown$)/ }) })
        .first(),
    ).toBeVisible();
    times.push(observed);
    phases.push(await watch.finish(observed));
    scripts.push(
      await page.evaluate(
        () =>
          performance
            .getEntriesByType('resource')
            .filter((entry) => (entry as PerformanceResourceTiming).initiatorType === 'script')
            .length,
      ),
    );
    await cold.close();
  }
  return { times, scripts, phases };
}

/**
 * On Windows `pnpm` is a `.cmd` shim, which Node only starts through a shell, and a negative pid
 * (a POSIX process group) cannot be signalled: the preview server is started without `detached`
 * and stopped with `taskkill /T`, which ends the shell and everything under it.
 */
const WINDOWS = process.platform === 'win32';

/** Build the panel bundled with the emulator switch on, serve it, and return its URL. */
export function startPreview(panelPort: number): { url: string; server: ChildProcess } {
  const outDir = resolve('test-results/cold-load-preview-dist');
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    VITE_FIREBASE_PROJECT_ID: process.env.GCLOUD_PROJECT ?? 'demo-locapush',
    VITE_EMULATOR_AUTH_PORT: process.env.TMS_E2E_AUTH_PORT ?? '',
    VITE_EMULATOR_FIRESTORE_PORT: process.env.TMS_E2E_FIRESTORE_PORT ?? '',
    VITE_EMULATOR_STORAGE_PORT: process.env.TMS_E2E_STORAGE_PORT ?? '',
    VITE_EMULATOR_FUNCTIONS_PORT: process.env.TMS_E2E_FUNCTIONS_PORT ?? '',
    // The redesign by the build default, as production ships it since the M7 cutover.
    VITE_UI_V2: 'true',
  };
  const built = spawnSync(
    'pnpm',
    [
      '--filter',
      '@locapush/panel',
      'exec',
      'vite',
      'build',
      '--mode',
      'development',
      '--outDir',
      outDir,
      '--emptyOutDir',
    ],
    { env, encoding: 'utf8', shell: WINDOWS },
  );
  if (built.status !== 0) {
    throw new Error(`preview build failed:\n${built.stdout}\n${built.stderr}`);
  }
  // Above both dev servers (`support/servers.ts`): the old-default one sits on the panel port + 1.
  const port = Math.max(panelPort, OLD_DEFAULT_PORT) + 1;
  const server = spawn(
    'pnpm',
    [
      '--filter',
      '@locapush/panel',
      'exec',
      'vite',
      'preview',
      '--outDir',
      outDir,
      '--port',
      String(port),
      '--strictPort',
      '--host',
      '127.0.0.1',
    ],
    { env, stdio: 'ignore', detached: !WINDOWS, shell: WINDOWS, windowsHide: true },
  );
  return { url: `http://127.0.0.1:${String(port)}`, server };
}

export async function waitForServer(url: string): Promise<void> {
  for (let i = 0; i < 120; i += 1) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error(`${url} did not come up`);
}

export function stopPreview(server: ChildProcess): void {
  if (server.pid === undefined) return;
  if (WINDOWS) spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  else process.kill(-server.pid, 'SIGTERM');
}
