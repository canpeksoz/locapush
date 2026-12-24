/**
 * Cold load of the Keys page on the REAL Cobalt data (Item 8, docs/DECISIONS.md). Opt-in:
 *
 *   node scripts/exportProjectReadOnly.ts --project __FIREBASE_PROJECT_ID__     # read only, writes local-exports/
 *   TMS_E2E_REAL_SEED=local-exports/<id>.json pnpm test:e2e -- e2e/v2-cold-load-real --project v2-1440
 *
 * Without TMS_E2E_REAL_SEED the test is skipped: the data is never committed, so CI has none.
 *
 * THE METHOD is Lane F's (`e2e/v2-cold-load.spec.ts`, DECISIONS Lane F #9), repeated: one context
 * signs in, ONLY its Auth IndexedDB is carried to a fresh context per run (empty HTTP cache, no app
 * state, no Firestore lease), and the clock runs from `page.goto` to the heading reading
 * "Keys <count>" AND the first key row painted. At least five runs (`TMS_E2E_REAL_RUNS`); the
 * median is held to the 2 s budget and the max is printed beside it.
 *
 * TWO SERVERS (`e2e/support/cold-load.ts`). The budget is held on the BUNDLED panel (a
 * production-like build served by `vite preview`), which is what a person loads; the Vite DEV
 * server (unbundled modules, what Lane F measured) is measured the same way and printed as a
 * diagnostic. Until the M7 gate (2026-11-09) the bundled build was opt-in
 * (`TMS_E2E_REAL_PREVIEW=1`) and the dev server was the one asserted.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'playwright/test';
import { COBALT_USER } from '../scripts/fixtures/cobalt.mjs';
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
  describePhases,
  largestClockGap,
  machineLine,
  phaseSummary,
} from './support/cold-load-phases';
import { adminDb } from './support/emulator';
import { resetCobalt } from './support/reset';

const SEED = process.env.TMS_E2E_REAL_SEED ?? '';
const RUNS = Math.max(5, Number(process.env.TMS_E2E_REAL_RUNS ?? '5'));

test.skip(SEED === '', 'TMS_E2E_REAL_SEED is not set: the real-data export is never committed.');

/**
 * The parts of the export file this spec reads. The file is loaded by RUNNING
 * `scripts/loadProjectExport.ts` (Node strips its types) rather than importing it: Playwright
 * compiles spec imports to CommonJS, and the script is an ES module (`scripts/package.json`).
 */
interface ExportSummary {
  source: { projectId: string };
  project: { workspaceId?: unknown };
  counts: { keys: number; locales: number };
}

function loadSeed(file: string, asUid: string): void {
  const loaded = spawnSync(
    'node',
    ['scripts/loadProjectExport.ts', file, '--as-uid', asUid, '--as-email', COBALT_USER.email],
    { env: process.env, encoding: 'utf8' },
  );
  if (loaded.status !== 0) throw new Error(`loadProjectExport failed:\n${loaded.stderr}`);
}

// No trace recorder in the timed window: `v2-cold-load.spec.ts` says why.
test.use({ trace: 'off' });

test('Keys opens the real Cobalt project in under 2 s on a cold load', async ({
  browser,
}, testInfo) => {
  test.setTimeout(900_000);
  const exported = JSON.parse(readFileSync(resolve(SEED), 'utf8')) as ExportSummary;
  const keyCount = exported.counts.keys;
  const projectId = exported.source.projectId;
  const workspace =
    typeof exported.project.workspaceId === 'string' ? exported.project.workspaceId : 'operator';
  const path = `/w/${workspace}/p/${projectId}/keys`;
  await resetCobalt();

  const devURL = testInfo.project.use.baseURL ?? '';
  const dev = await signedInSession(browser, devURL);
  expect(dev.uid).not.toBe('');
  loadSeed(resolve(SEED), dev.uid);
  // Control on the seed: the emulator holds what the export holds.
  const stored = await adminDb().collection(`projects/${projectId}/keys`).get();
  expect(stored.size).toBe(keyCount);
  // The emulator's first query is JVM warm-up, not the panel's cost (Lane F #9).
  await adminDb().collection(`projects/${projectId}/keys`).get();

  const { url, server } = startPreview(Number(process.env.TMS_E2E_PANEL_PORT ?? '5173'));
  let bundled: Awaited<ReturnType<typeof coldLoads>>;
  try {
    await waitForServer(url);
    const preview = await signedInSession(browser, url);
    expect(preview.uid).toBe(dev.uid);
    bundled = await coldLoads(browser, url, preview.session, path, keyCount, RUNS);
  } finally {
    stopPreview(server);
  }
  const unbundled = await coldLoads(browser, devURL, dev.session, path, keyCount, RUNS);

  console.log(machineLine());
  console.log(
    `real-seed cold load phases (bundled, medians, ms): ${JSON.stringify(phaseSummary(bundled.phases))}`,
  );
  bundled.phases.forEach((phases, run) => {
    for (const text of describePhases(run, phases)) console.log(text);
  });
  for (const [name, result] of [
    ['bundled', bundled],
    ['dev server, diagnostic', unbundled],
  ] as const) {
    const line =
      `real-seed cold load (${name}): ${String(keyCount)} keys x ${String(exported.counts.locales)} locales, ` +
      `runs ${result.times.join(', ')} ms; median ${String(median(result.times))} ms, ` +
      `max ${String(Math.max(...result.times))} ms; scripts ${String(Math.max(...result.scripts))}`;
    console.log(line);
    testInfo.annotations.push({ type: `cold-load-real-${name}`, description: line });
  }
  // Control that the build timed IS the bundled one: a fraction of the dev server's scripts.
  expect(Math.max(...bundled.scripts)).toBeLessThan(Math.min(...unbundled.scripts) / 4);
  // Control that the clock stopped on the page, not on a retry step (`support/cold-load.ts`).
  expect(largestClockGap(bundled.phases)).not.toBeNull();
  expect(largestClockGap(bundled.phases)).toBeLessThan(CLOCK_GAP_MS);
  expect(median(bundled.times)).toBeLessThan(BUDGET_MS);
});
