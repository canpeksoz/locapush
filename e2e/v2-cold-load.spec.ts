/**
 * Cold load of a Cobalt-sized project's Keys page (brief section 8: "544 keys and 52 locales in
 * under 2 s on a cold load, measured with Playwright").
 *
 * THE FIXTURE. The golden-path seed is 50 keys x 6 locales and stays that size; this spec writes a
 * second project, `cobalt-full`, with 544 keys x 52 locales (English source + the first 51 other
 * locales of `LOCALES`), the seeded account as admin, cells filled to Cobalt-like proportions
 * (mostly reviewed or auto translated, some empty). Written with the Admin SDK in 500-write
 * batches; deterministic, no clock.
 *
 * THE MEASUREMENT (`e2e/support/cold-load.ts`). A fresh context per run that carries only the
 * signed-in Auth session: empty HTTP cache, no app state, no warm Firestore listener. Timed from
 * `page.goto` to the Keys heading reading "Keys 544" AND the first key row painted, five runs, the
 * median held to 2 s, against the BUNDLED panel (a production-like build served by `vite preview`).
 * The Vite dev server's number is printed beside it as a diagnostic only: it fetches ~226
 * unbundled modules no user fetches (CI run 42575950873 read 4898 ms there; M7 gate, 2026-11-09).
 */
import { expect, test } from 'playwright/test';
import { FieldValue } from 'firebase-admin/firestore';
import { DEFAULT_WORKSPACE_ID, LOCALES } from '@locapush/shared';
import { COBALT_PROJECT, COBALT_USER } from '../scripts/fixtures/cobalt.mjs';
import {
  BUDGET_MS,
  coldLoads,
  median,
  signedInSession,
  startPreview,
  stopPreview,
  waitForServer,
} from './support/cold-load';
import {
  CLOCK_GAP_MS,
  cpuThrottleRate,
  describePhases,
  largestClockGap,
  machineLine,
  phaseSummary,
} from './support/cold-load-phases';
import { adminDb } from './support/emulator';
import { resetCobalt } from './support/reset';

const PROJECT_ID = 'cobalt-full';
const KEY_COUNT = 544;
const LOCALE_COUNT = 52;
const RUNS = 5;

const SOURCE = 'en';
const TARGETS = LOCALES.map((l) => l.code)
  .filter((code) => code !== SOURCE)
  .slice(0, LOCALE_COUNT - 1);
const NAMESPACES = [
  'home',
  'settings',
  'paywall',
  'onboarding',
  'errors',
  'stats',
  'auth',
  'share',
];

/** The fixture's cell for key `i`, locale index `j`: about 70% reviewed, 25% machine, 5% empty. */
function cellState(i: number, j: number): 'reviewed' | 'machine' | 'empty' {
  const n = (i * 31 + j * 17) % 20;
  return n === 0 ? 'empty' : n < 6 ? 'machine' : 'reviewed';
}

async function seedFullSizeProject(uid: string): Promise<void> {
  const db = adminDb();
  const project = db.doc(`projects/${PROJECT_ID}`);
  await project.set({
    ...COBALT_PROJECT,
    name: 'Cobalt full size',
    locales: TARGETS,
    rtlLocales: TARGETS.filter((code) => LOCALES.find((l) => l.code === code)?.rtl === true),
    memberUids: [uid],
    // Item 1: reachable only through its workspace; the seed's bootstrap made `uid` its owner.
    workspaceId: DEFAULT_WORKSPACE_ID,
    keyCount: KEY_COUNT,
    publishedVersion: 0,
    draftDirty: true,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  await project.collection('members').doc(uid).set({ role: 'admin', email: COBALT_USER.email });
  let batch = db.batch();
  let writes = 0;
  for (let i = 0; i < KEY_COUNT; i += 1) {
    const namespace = NAMESPACES[i % NAMESPACES.length] ?? 'home';
    const name = `${namespace}.string_${String(i).padStart(3, '0')}`;
    const english = `Cobalt string ${String(i)} for the ${namespace} screen`;
    const translations: Record<string, string> = { [SOURCE]: english };
    const status: Record<string, string> = { [SOURCE]: 'source' };
    TARGETS.forEach((locale, j) => {
      const state = cellState(i, j);
      translations[locale] = state === 'empty' ? '' : `${locale}: ${english}`;
      status[locale] = state;
    });
    batch.set(project.collection('keys').doc(name), {
      name,
      namespace,
      description: '',
      tags: [],
      type: 'text',
      placeholders: [],
      translations,
      status,
      dirty: true,
      updatedBy: uid,
      sourceUpdatedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    writes += 1;
    if (writes === 500) {
      await batch.commit();
      batch = db.batch();
      writes = 0;
    }
  }
  if (writes > 0) await batch.commit();
}

/*
 * NO TRACE RECORDER IN THE TIMED WINDOW (docs/DECISIONS.md "M7 cold load on CI"). The config's
 * `trace: 'retain-on-failure'` records EVERY context, the ones `coldLoads` opens included, with
 * `screenshots: true`: a screencast encoded for the whole load, plus a DOM snapshot per action. A
 * person's browser does none of that. A/B on one machine at 4x CPU throttle, alternating: trace on
 * 1185 and 1173 ms, trace off 1055 and 1031 ms; on a 2-vCPU runner the encoder competes with the
 * page for the same two cores. This spec prints its phases instead of keeping a trace.
 */
test.use({ trace: 'off' });

test('Keys opens a 544-key x 52-locale project in under 2 s on a cold load', async ({
  browser,
}, testInfo) => {
  test.setTimeout(300_000);
  await resetCobalt();
  const devURL = testInfo.project.use.baseURL ?? '';
  const dev = await signedInSession(browser, devURL);
  expect(dev.uid).not.toBe('');
  await seedFullSizeProject(dev.uid);
  // Control on the fixture: the size the brief names, read back.
  const keys = await adminDb().collection(`projects/${PROJECT_ID}/keys`).count().get();
  expect(keys.data().count).toBe(KEY_COUNT);
  expect(TARGETS.length + 1).toBe(LOCALE_COUNT);

  // The EMULATOR's first query over freshly written documents is slow (JVM warm-up), and that is
  // not the panel's cost: production Firestore is never cold. One Admin read of the same
  // collection takes it, so the browser below measures the app, not the emulator's JIT.
  const emulatorWarm = Date.now();
  await adminDb().collection(`projects/${PROJECT_ID}/keys`).get();
  console.log(`emulator first read (Admin): ${String(Date.now() - emulatorWarm)} ms`);

  const path = `/w/operator/p/${PROJECT_ID}/keys`;
  const { url, server } = startPreview(Number(process.env.TMS_E2E_PANEL_PORT ?? '5173'));
  let bundled: Awaited<ReturnType<typeof coldLoads>>;
  try {
    await waitForServer(url);
    const preview = await signedInSession(browser, url);
    expect(preview.uid).toBe(dev.uid);
    bundled = await coldLoads(browser, url, preview.session, path, KEY_COUNT, RUNS);
  } finally {
    stopPreview(server);
  }
  // Diagnostic only, not held to the budget: the dev server's unbundled modules.
  const unbundled = await coldLoads(browser, devURL, dev.session, path, KEY_COUNT, 1);

  const line = (name: string, result: typeof bundled) =>
    `cold load (${name}): Keys ${String(KEY_COUNT)} x ${String(LOCALE_COUNT)} locales, runs ` +
    `${result.times.join(', ')} ms; median ${String(median(result.times))} ms, max ` +
    `${String(Math.max(...result.times))} ms; scripts ${String(Math.max(...result.scripts))}`;
  console.log(machineLine());
  console.log(line('bundled', bundled));
  console.log(line('dev server, diagnostic', unbundled));
  // Where the bundled runs' time went (`support/cold-load-phases.ts`): which side owns the budget.
  console.log(
    `cold load phases (bundled, medians, ms; cpu throttle ${String(cpuThrottleRate())}x): ` +
      JSON.stringify(phaseSummary(bundled.phases)),
  );
  bundled.phases.forEach((phases, run) => {
    for (const text of describePhases(run, phases)) console.log(text);
  });
  testInfo.annotations.push({ type: 'cold-load-ms', description: String(median(bundled.times)) });

  // Control that the build timed IS the bundled one: a fraction of the dev server's scripts.
  expect(Math.max(...bundled.scripts)).toBeLessThan(Math.min(...unbundled.scripts) / 4);
  // Control that the clock stopped on the page, not on a retry step (`support/cold-load.ts`).
  expect(largestClockGap(bundled.phases)).not.toBeNull();
  expect(largestClockGap(bundled.phases)).toBeLessThan(CLOCK_GAP_MS);
  expect(median(bundled.times)).toBeLessThan(BUDGET_MS);
});
