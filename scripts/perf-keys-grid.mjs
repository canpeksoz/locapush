/**
 * Measure the keys grid in a real browser, at the size the build document names.
 *
 * jsdom can count DOM nodes and nothing else: it never paints and it has no
 * heap accounting, so "render time" measured there is the cost of building a
 * React tree, not the cost a person feels. This drives real Chromium against
 * the real panel and the real emulator data, and every number below is read
 * from inside the page.
 *
 *   pnpm perf                    # against whatever pnpm dev is serving
 *   PERF_SCROLL_SECONDS=120 pnpm perf
 *   pnpm perf:soak               # the same, plus the 120 s listener soak
 *
 * Requires: `pnpm dev` running, and a seeded project (`pnpm seed --keys 5000`).
 *
 * WHAT ONE RUN NOW MEASURES, AND WHY IT IS FOUR LOADS AND NOT ONE (M3, C3).
 * Enabling `persistentLocalCache` is a claim about the SECOND visit, and a warm
 * number on its own says nothing — it has to sit next to the cold number it is
 * being compared with, taken by the same instrument in the same run on the same
 * machine, or the comparison is against a figure from another day. So:
 *
 *   1. COLD      — a fresh browser context: no IndexedDB, nothing cached.
 *   2. TAB       — Keys → Import → Keys inside one page session. Costs a
 *                  remount, and with `staleTime: Infinity` should cost no read.
 *   3. WARM      — a full page reload in the SAME context, so the SPA, the
 *                  module graph and react-query's cache are all gone and
 *                  IndexedDB is the only thing that survived. This is the number
 *                  `persistentLocalCache` is responsible for.
 *   4. NO-IDB    — a context with `indexedDB` deleted, which is what a private
 *                  window or a locked-down webview looks like. It answers the
 *                  question "does the panel still start", with a number rather
 *                  than a promise.
 *
 * HEAP IS READ TWO WAYS, ON PURPOSE. `performance.memory.usedJSHeapSize` is what
 * the earlier runs in `docs/perf-keys-grid.md` used, so it is kept for
 * continuity; it is a rounded figure whose value depends on when the GC last
 * ran. Beside it, this now takes a CDP reading — `HeapProfiler.collectGarbage`
 * followed by `Performance.getMetrics` — which is a post-collection number and
 * therefore the one to quote for a leak question. Both count ONLY the main
 * isolate's JS heap: neither says anything about DOM nodes the renderer holds,
 * about the compositor's layers, or about the Firestore data sitting in
 * IndexedDB on disk. `performance.measureUserAgentSpecificMemory()` would cover
 * more of that, but it requires a cross-origin-isolated page and the panel's dev
 * server sends no COOP/COEP headers; the script asks for it anyway and records
 * why it was refused rather than leaving the reader to wonder.
 */
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const PANEL = process.env.PERF_PANEL_URL ?? 'http://localhost:5173';
const PROJECT = process.env.PERF_PROJECT_ID ?? 'seeded-project';
const EMAIL = process.env.PERF_EMAIL ?? 'cem@locapush.com';
const SCROLL_SECONDS = Number(process.env.PERF_SCROLL_SECONDS ?? 120);
const KEYSTROKES = Number(process.env.PERF_KEYSTROKES ?? 120);
// Off by default: two idle minutes doubles the length of a routine run. The
// number still has to exist, so `pnpm perf:soak` turns it on.
const SOAK_SECONDS = Number(process.env.PERF_SOAK_SECONDS ?? 0);
const OUT = process.env.PERF_OUT ?? 'perf-keys-grid.json';

const browser = await chromium.launch({
  args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'],
});

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

/** The page's own view of its heap: the figure the earlier runs quoted. */
async function heapMiB(page) {
  const bytes = await page.evaluate(() => {
    const memory = performance.memory;
    return memory ? memory.usedJSHeapSize : 0;
  });
  return bytes / 1024 / 1024;
}

/**
 * A CDP session that can force a collection before it reads the heap.
 *
 * `performance.memory` reports whatever the heap happens to hold, so a number
 * taken just before a GC and one taken just after differ by more than any leak
 * this is looking for. `HeapProfiler.collectGarbage` removes that variable.
 */
async function openMetrics(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('HeapProfiler.enable');
  await cdp.send('Network.enable');

  // THE BYTE COUNTER IS THE ONE THAT SETTLES C3. Time-to-first-painted-row
  // cannot see a refetch: react-query paints its cached rows immediately and
  // re-reads the collection behind them, so a tab switch that quietly downloads
  // 5,000 documents again and one that downloads nothing both paint in ~55 ms.
  // Firestore talks over a long-lived WebChannel stream, so counting REQUESTS
  // does not see it either — one request carries the whole download.
  // `Network.dataReceived` fires per chunk with the encoded length, which is why
  // the accounting is done there: megabytes mean the documents came over the
  // wire, kilobytes mean they did not.
  const firestoreRequests = new Set();
  let firestoreBytes = 0;
  cdp.on('Network.requestWillBeSent', (event) => {
    // The emulator and production use the same path, so matching on the service
    // name rather than the host keeps this working against either.
    if (event.request.url.includes('/google.firestore.v1.Firestore/')) {
      firestoreRequests.add(event.requestId);
    }
  });
  cdp.on('Network.dataReceived', (event) => {
    if (!firestoreRequests.has(event.requestId)) return;
    firestoreBytes += event.encodedDataLength > 0 ? event.encodedDataLength : event.dataLength;
  });

  return {
    /** Bytes Firestore has delivered so far; take one before a phase and one after. */
    firestoreBytes: () => firestoreBytes,
    async sample() {
      await cdp.send('HeapProfiler.collectGarbage');
      const { metrics } = await cdp.send('Performance.getMetrics');
      const read = (name) => metrics.find((metric) => metric.name === name)?.value ?? 0;
      return {
        jsHeapAfterGcMiB: Number((read('JSHeapUsedSize') / 1024 / 1024).toFixed(1)),
        domNodes: read('Nodes'),
        jsEventListeners: read('JSEventListeners'),
      };
    },
  };
}

/**
 * What `performance.measureUserAgentSpecificMemory()` says, or why it would not
 * answer. Recorded rather than skipped: "we used the other instrument" is only
 * meaningful next to the reason.
 */
async function userAgentMemory(page) {
  return page.evaluate(async () => {
    if (typeof performance.measureUserAgentSpecificMemory !== 'function') {
      return {
        available: false,
        reason: 'performance.measureUserAgentSpecificMemory is undefined',
      };
    }
    if (!globalThis.crossOriginIsolated) {
      return {
        available: false,
        reason: 'the page is not cross-origin isolated (no COOP/COEP headers from the dev server)',
      };
    }
    try {
      const result = await performance.measureUserAgentSpecificMemory();
      return { available: true, bytes: result.bytes };
    } catch (error) {
      return { available: false, reason: String(error) };
    }
  });
}

/** Sign in through the Auth emulator's own popup, if the page is not already in. */
async function ensureSignedIn(page) {
  const projectsHeading = page.getByRole('heading', { name: 'Projects' });
  if (await projectsHeading.isVisible().catch(() => false)) return 'already signed in';

  const signInButton = page.getByRole('button', { name: /sign in with google/i });
  if (!(await signInButton.isVisible().catch(() => false))) {
    // Neither the list nor the button: give the page a moment to decide which.
    await Promise.race([
      projectsHeading.waitFor({ timeout: 15_000 }).catch(() => undefined),
      signInButton.waitFor({ timeout: 15_000 }).catch(() => undefined),
    ]);
    if (await projectsHeading.isVisible().catch(() => false)) return 'already signed in';
  }

  const popupPromise = page.waitForEvent('popup');
  await signInButton.click();
  const popup = await popupPromise;
  await popup.waitForLoadState('domcontentloaded');
  // The emulator's account list is built by script after load. Without a beat
  // here the row can be replaced under the click and sign-in silently never
  // lands; that cost two full runs before it was pinned down.
  await popup.waitForTimeout(1200);
  // The row is the click target — the email text inside it is not.
  // Clicking the row has raced with the emulator re-rendering its list, so retry
  // once before giving up: a flaked sign-in wastes a whole measurement run.
  const accountRow = popup.locator('li').filter({ hasText: EMAIL }).first();
  await accountRow.click({ timeout: 15_000 });
  await popup.waitForEvent('close', { timeout: 20_000 }).catch(() => undefined);
  try {
    await projectsHeading.waitFor({ timeout: 20_000 });
  } catch {
    if (!popup.isClosed()) await accountRow.click({ timeout: 15_000 }).catch(() => undefined);
    try {
      await projectsHeading.waitFor({ timeout: 25_000 });
    } catch (error) {
      console.error(
        'sign-in did not land. Page text:',
        (await page.innerText('body')).slice(0, 300),
      );
      throw error;
    }
  }
  return 'signed in through the emulator popup';
}

/**
 * Arm the in-page observer, then run `enter` — a real click from Playwright.
 *
 * Measured inside the page, but clicked from outside it. A synthetic
 * `link.click()` from page.evaluate escaped react-router entirely and triggered
 * a real navigation, which destroyed the execution context mid-measurement — so
 * the click has to be a trusted one from Playwright while the observer waits in
 * the page. A MutationObserver catches the first row cell and one animation
 * frame later the browser has actually painted it.
 */
async function measureRouteEnter(page, enter) {
  await page.evaluate(() => {
    window.__perfPromise = new Promise((resolve) => {
      const start = performance.now();
      const done = () => {
        requestAnimationFrame(() => {
          resolve(performance.now() - start);
        });
      };
      if (document.querySelector('[data-cell$="::en"]')) return done();
      const observer = new MutationObserver(() => {
        if (document.querySelector('[data-cell$="::en"]')) {
          observer.disconnect();
          done();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
  });
  await enter();
  // If this throws "Execution context was destroyed", the route was a full page
  // load rather than a client-side navigation, which is worth knowing on its own.
  const ms = await page.evaluate(() => window.__perfPromise);

  await page.getByRole('grid', { name: 'Translation keys' }).waitFor({ timeout: 60_000 });
  await page.waitForFunction(
    () => document.querySelectorAll('[data-cell$="::en"]').length > 5,
    undefined,
    { timeout: 60_000 },
  );
  return Number(ms.toFixed(1));
}

/**
 * Enter the Keys tab of the seeded project from the projects list.
 *
 * Target the seeded project by id, not "the first /keys link on the page".
 * The integration suite leaves its own small projects in the same emulator, and
 * clicking whichever sorts first would have measured a 3-key project while
 * reporting it as 5,000.
 */
function enterKeysTab(page) {
  return () => page.locator(`a[href="/p/${PROJECT}/keys"]`).click();
}

async function gridCounts(page) {
  return page.evaluate(() => ({
    rows: document.querySelectorAll('[role="row"]').length,
    cells: document.querySelectorAll('[role="gridcell"]').length,
    footer: document.body.innerText.match(/([\d,]+)\s+keys shown[^\n]*/)?.[0] ?? '',
    nodes: document.getElementsByTagName('*').length,
  }));
}

/* -------------------------------------------------------------------------- */
/* 1. COLD: a fresh context, so IndexedDB is empty                            */
/* -------------------------------------------------------------------------- */

const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
/** Everything the SDK said, so the memory-cache fallback can be quoted verbatim. */
const consoleLines = [];
page.on('console', (message) => {
  consoleLines.push(`${message.type()}: ${message.text()}`);
});

await page.goto(PANEL, { waitUntil: 'domcontentloaded' });
await ensureSignedIn(page);

const metrics = await openMetrics(context, page);
const bytesBeforeCold = metrics.firestoreBytes();
const coldRouteToRows = await measureRouteEnter(page, enterKeysTab(page));
// The rows are painted, but the download is not necessarily finished: settle
// before reading the byte counter, or the cold figure is an undercount and the
// next phase inherits the remainder.
await page.waitForTimeout(3000);
const coldFirestoreBytes = metrics.firestoreBytes() - bytesBeforeCold;
const counts = await gridCounts(page);
const heapAfterLoad = await heapMiB(page);
const afterLoadMetrics = await metrics.sample();
const uaMemory = await userAgentMemory(page);

/* -------------------------------------------------------------------------- */
/* 2. TAB SWITCH: leave the Keys tab and come back, inside one page session   */
/* -------------------------------------------------------------------------- */

// Import, not Publish: the Import screen calls `useKeys` too, which is the
// harder case — it shares the cache entry, so a re-read here would show up as a
// second load of the same 5,000 documents rather than as an idle screen.
await page.locator(`a[href="/p/${PROJECT}/import"]`).click();
await page
  .getByRole('heading', { name: /import/i })
  .first()
  .waitFor({ timeout: 30_000 });
// SETTLE BEFORE OPENING THE WINDOW. The Import screen calls `useKeys` too, so
// arriving there starts its own read of the same collection — and the first
// version of this measurement opened the byte window while that read was still
// streaming, which charged the tab switch for a download it had not made. The
// heading appearing is not the end of that traffic; this wait is.
await page.waitForTimeout(6000);
const bytesBeforeTab = metrics.firestoreBytes();
const tabSwitchToRows = await measureRouteEnter(page, () =>
  page.locator(`a[href="/p/${PROJECT}/keys"]`).click(),
);
// The whole question here is whether anything was re-read, and a refetch that
// started on remount is still arriving while the cached rows are already on
// screen. Give it time to show up, or the answer is "no bytes" by construction.
await page.waitForTimeout(5000);
const tabSwitchFirestoreBytes = metrics.firestoreBytes() - bytesBeforeTab;

/* -------------------------------------------------------------------------- */
/* 3. p95 keystroke -> paint while editing                                    */
/* -------------------------------------------------------------------------- */

const firstTarget = page.locator('[role="gridcell"][data-cell*="::tr"]').first();
await firstTarget.click();
await page.locator('textarea').first().waitFor({ timeout: 15_000 });

await page.evaluate(() => {
  window.__keys = [];
  window.__onKeyDown = () => {
    const t0 = performance.now();
    requestAnimationFrame(() => {
      window.__keys.push(performance.now() - t0);
    });
  };
  document.addEventListener('keydown', window.__onKeyDown, true);
});
for (let i = 0; i < KEYSTROKES; i += 1) {
  await page.keyboard.type('a', { delay: 8 });
}
const keystrokes = await page.evaluate(() => {
  document.removeEventListener('keydown', window.__onKeyDown, true);
  return window.__keys;
});
// Escape, so the edit is abandoned rather than written: a run of this script
// must not change the fixture it measured.
await page.keyboard.press('Escape');

/* -------------------------------------------------------------------------- */
/* 4. Memory after sustained scrolling                                        */
/* -------------------------------------------------------------------------- */

const scrolled = await page.evaluate(async (seconds) => {
  const grid = document.querySelector('[role="grid"]');
  if (!grid) return { passes: 0, maxScrollTop: 0 };
  const deadline = performance.now() + seconds * 1000;
  let passes = 0;
  let maxScrollTop = 0;
  let direction = 1;
  while (performance.now() < deadline) {
    grid.scrollTop += direction * 900;
    maxScrollTop = Math.max(maxScrollTop, grid.scrollTop);
    if (grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 1) direction = -1;
    if (grid.scrollTop <= 0) {
      direction = 1;
      passes += 1;
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  return { passes, maxScrollTop, scrollHeight: grid.scrollHeight };
}, SCROLL_SECONDS);

const heapAfterScroll = await heapMiB(page);
const countsAfterScroll = await page.evaluate(() => ({
  rows: document.querySelectorAll('[role="row"]').length,
  nodes: document.getElementsByTagName('*').length,
}));

/* -------------------------------------------------------------------------- */
/* 5. THE LISTENER SOAK                                                       */
/* -------------------------------------------------------------------------- */

/**
 * An idle Keys tab with a live `onSnapshot` open on 5,000 documents.
 *
 * Scrolling is deliberately NOT part of this. The scroll figure above answers a
 * question about the virtualiser; this one answers a question about the
 * listener, and mixing them would let one explain away the other. A watch stream
 * that accumulates — an unbounded snapshot buffer, a listener re-subscribed on
 * every render, documents retained per delivery — is invisible in a page-load
 * timing and shows up here as a heap that does not come back down after a
 * forced collection.
 */
let soak = {
  seconds: 0,
  ran: false,
  reason: 'PERF_SOAK_SECONDS is 0 (pnpm perf:soak turns it on)',
};
if (SOAK_SECONDS > 0) {
  await page.evaluate(() => {
    const grid = document.querySelector('[role="grid"]');
    if (grid) grid.scrollTop = 0;
  });
  const before = await metrics.sample();
  const beforeSelfReported = await heapMiB(page);
  await page.waitForTimeout(SOAK_SECONDS * 1000);
  const after = await metrics.sample();
  const afterSelfReported = await heapMiB(page);
  soak = {
    ran: true,
    seconds: SOAK_SECONDS,
    idle: true,
    // What the script actually observed: the Keys tab was mounted for the whole
    // window. Whether a listener is open is a property of the BUILD, not
    // something this process can see, and asserting it here would have printed
    // `listenerOpen: true` for the control run that has no listener at all.
    keysTabMounted: true,
    before,
    after,
    jsHeapGrowthMiB: Number((after.jsHeapAfterGcMiB - before.jsHeapAfterGcMiB).toFixed(1)),
    domNodeGrowth: after.domNodes - before.domNodes,
    jsEventListenerGrowth: after.jsEventListeners - before.jsEventListeners,
    selfReportedBeforeMiB: Number(beforeSelfReported.toFixed(1)),
    selfReportedAfterMiB: Number(afterSelfReported.toFixed(1)),
  };
}

/* -------------------------------------------------------------------------- */
/* 6. WARM: a full page reload in the same context                            */
/* -------------------------------------------------------------------------- */

// `goto`, not an in-app link: the SPA, its module graph and react-query's cache
// all have to die, so that the ONLY thing carried into this load is what
// `persistentLocalCache` put in IndexedDB. Anything less measures react-query.
await page.goto(PANEL, { waitUntil: 'domcontentloaded' });
const warmSignIn = await ensureSignedIn(page);
const bytesBeforeWarm = metrics.firestoreBytes();
const warmRouteToRows = await measureRouteEnter(page, enterKeysTab(page));
await page.waitForTimeout(3000);
const warmFirestoreBytes = metrics.firestoreBytes() - bytesBeforeWarm;
const warmCounts = await gridCounts(page);
const warmHeapAfterLoad = await heapMiB(page);

/**
 * A THIRD load, identical to the second.
 *
 * The second load is the first one that could benefit from the cache, so it is
 * also the one still writing whatever the first load did not finish. If the wire
 * cost of a repeat load is going to fall, it has fallen by here — and if this
 * number matches the warm one exactly, the cache is not saving wire traffic in
 * this environment, which is a fact about the environment worth having.
 */
await page.goto(PANEL, { waitUntil: 'domcontentloaded' });
await ensureSignedIn(page);
const bytesBeforeWarmer = metrics.firestoreBytes();
const warmerRouteToRows = await measureRouteEnter(page, enterKeysTab(page));
await page.waitForTimeout(3000);
const warmerFirestoreBytes = metrics.firestoreBytes() - bytesBeforeWarmer;

/* -------------------------------------------------------------------------- */
/* 6b. FIRESTORE UNREACHABLE: where did the rows come from?                   */
/* -------------------------------------------------------------------------- */

/**
 * Reload with the Firestore backend blocked and see whether the grid still fills.
 *
 * THIS IS THE ONE THAT PROVES PERSISTENCE, and it exists because the byte
 * counter could not. Against the emulator every phase pulls the whole result set
 * over the wire whether or not a cache is enabled, so "bytes saved" is not a
 * measurement this environment can produce. Whether the 5,000 documents are on
 * the client's own disk is a different question, and this answers it directly:
 * the app shell and Auth still load, Firestore does not, and rows can therefore
 * only have come from IndexedDB.
 *
 * The control is the run without `persistentLocalCache`, where this MUST come up
 * empty. A phase that reported success in both builds would be measuring the
 * page's ability to render a grid element, not the cache.
 */
await page.unrouteAll?.({ behavior: 'ignoreErrors' }).catch(() => undefined);
await page.route('**/*', (route) => {
  if (route.request().url().includes('/google.firestore.v1.Firestore/')) return route.abort();
  return route.continue();
});
let firestoreBlocked;
try {
  // STRAIGHT TO THE KEYS URL, not via the projects list. The list is itself a
  // Firestore read, so with the backend blocked and no cache it never arrives —
  // and waiting for it turned the control run (the one that is SUPPOSED to find
  // nothing) into a hang rather than a result. Auth is persisted separately and
  // is not blocked here, so the route resolves without signing in again.
  const started = Date.now();
  await page.goto(`${PANEL}/p/${PROJECT}/keys`, { waitUntil: 'domcontentloaded' });
  // Bounded, and a failure here is an ANSWER rather than an error: with no cache
  // there is nothing to render and the wait is supposed to run out.
  await page
    .waitForFunction(() => document.querySelectorAll('[data-cell$="::en"]').length > 5, undefined, {
      timeout: 25_000,
    })
    .catch(() => undefined);
  const counted = await page.evaluate(
    () => document.querySelectorAll('[data-cell$="::en"]').length,
  );
  firestoreBlocked = {
    rowsRenderedWithoutTheBackend: counted,
    servedFromLocalCache: counted > 5,
    msToRows: counted > 5 ? Date.now() - started : null,
    footerLine: (await gridCounts(page)).footer,
  };
} catch (error) {
  firestoreBlocked = { servedFromLocalCache: false, error: String(error).slice(0, 300) };
}
await page.unroute('**/*').catch(() => undefined);

/* -------------------------------------------------------------------------- */
/* 7. NO-IDB: the panel with IndexedDB taken away                             */
/* -------------------------------------------------------------------------- */

/**
 * What a private window or a restricted webview looks like.
 *
 * `persistentLocalCache` cannot start without IndexedDB, and the question this
 * answers is not "does it warn" but "does the grid still come up". The SDK's own
 * fallback is supposed to install a memory cache; if it did not, this load would
 * hang or throw rather than being merely as slow as the cold one.
 */
// The blocked-IndexedDB phase costs a whole extra sign-in and load. It is the
// answer to "does the panel still start", so it is on by default; an A/B sweep
// that only wants the load numbers turns it off.
const SKIP_NO_IDB = process.env.PERF_SKIP_NO_IDB === '1';
const blockedContext = SKIP_NO_IDB
  ? null
  : await browser.newContext({ viewport: { width: 1440, height: 900 } });
const blockedConsole = [];
const blockedPage = blockedContext === null ? null : await blockedContext.newPage();
blockedPage?.on('console', (message) => {
  blockedConsole.push(`${message.type()}: ${message.text()}`);
});
await blockedPage?.addInitScript(() => {
  // Deleted rather than stubbed with a thrower: an absent `indexedDB` is what
  // the SDK's availability check actually meets in a locked-down webview.
  delete window.indexedDB;
  Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
});

let noIndexedDb = { skipped: true, reason: 'PERF_SKIP_NO_IDB=1' };
try {
  if (blockedPage === null) throw new Error('skipped');
  await blockedPage.goto(PANEL, { waitUntil: 'domcontentloaded' });
  await ensureSignedIn(blockedPage);
  const blockedRouteToRows = await measureRouteEnter(blockedPage, enterKeysTab(blockedPage));
  const blockedCounts = await gridCounts(blockedPage);
  noIndexedDb = {
    gridRendered: true,
    routeEnterToFirstPaintedRowsMs: blockedRouteToRows,
    footerLine: blockedCounts.footer,
    domRowsMounted: blockedCounts.rows,
    indexedDbSeenByThePage: await blockedPage.evaluate(() => typeof window.indexedDB),
    sdkFellBackToMemoryCache: blockedConsole.some((line) =>
      /Falling back to memory cache/i.test(line),
    ),
    sdkLines: blockedConsole
      .filter((line) => /cache|indexeddb|persistence/i.test(line))
      .slice(0, 6),
  };
} catch (error) {
  if (!SKIP_NO_IDB) {
    noIndexedDb = {
      gridRendered: false,
      error: String(error).slice(0, 400),
      sdkLines: blockedConsole.slice(-10),
    };
  }
}

/* -------------------------------------------------------------------------- */

const report = {
  measuredAt: new Date().toISOString(),
  browser: 'chromium (playwright ' + (await browser.version()) + ')',
  viewport: '1440x900',
  project: PROJECT,
  panelUrl: PANEL,
  footerLine: counts.footer,
  domRowsMounted: counts.rows,
  domGridCells: counts.cells,
  domNodesTotal: counts.nodes,
  /**
   * The headline comparison. All three enter the same Keys tab and stop at the
   * same painted row; they differ only in what was allowed to survive.
   */
  routeEnterToFirstPaintedRowsMs: {
    cold: coldRouteToRows,
    tabSwitchWithinSession: tabSwitchToRows,
    warmAfterFullReload: warmRouteToRows,
    secondWarmReload: warmerRouteToRows,
  },
  /**
   * Bytes Firestore delivered during each phase, off `Network.dataReceived`.
   * This is what says whether the documents came over the wire; the paint
   * timings above cannot, because cached rows paint while a refetch is still in
   * flight behind them.
   */
  firestoreBytesReceived: {
    cold: coldFirestoreBytes,
    tabSwitchWithinSession: tabSwitchFirestoreBytes,
    warmAfterFullReload: warmFirestoreBytes,
    secondWarmReload: warmerFirestoreBytes,
  },
  // Kept at the old key too, so a run of this script can still be compared with
  // the numbers already recorded in `docs/perf-keys-grid.md`.
  coldRouteEnterToFirstPaintedRowsMs: coldRouteToRows,
  warm: {
    signIn: warmSignIn,
    footerLine: warmCounts.footer,
    domRowsMounted: warmCounts.rows,
    heapAfterLoadMiB: Number(warmHeapAfterLoad.toFixed(1)),
  },
  keystrokeToPaintMs: {
    samples: keystrokes.length,
    p50: Number(percentile(keystrokes, 50).toFixed(2)),
    p95: Number(percentile(keystrokes, 95).toFixed(2)),
    p99: Number(percentile(keystrokes, 99).toFixed(2)),
    max: Number(Math.max(...keystrokes).toFixed(2)),
  },
  heapAfterLoadMiB: Number(heapAfterLoad.toFixed(1)),
  afterLoadMetrics,
  userAgentSpecificMemory: uaMemory,
  scrolling: { seconds: SCROLL_SECONDS, ...scrolled },
  heapAfterScrollMiB: Number(heapAfterScroll.toFixed(1)),
  heapGrowthMiB: Number((heapAfterScroll - heapAfterLoad).toFixed(1)),
  domRowsAfterScroll: countsAfterScroll.rows,
  domNodesAfterScroll: countsAfterScroll.nodes,
  firestoreBlocked,
  listenerSoak: soak,
  noIndexedDb,
  sdkCacheLines: consoleLines
    .filter((line) => /cache|indexeddb|persistence/i.test(line))
    .slice(0, 6),
};

writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
await browser.close();
