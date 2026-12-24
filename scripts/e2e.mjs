/**
 * `pnpm test:e2e`: build the Functions, start a fresh emulator suite, seed Cobalt, run Playwright
 * (every project in `e2e/playwright.config.ts`: the old-UI golden path and the v2 specs).
 *
 *   pnpm test:e2e                                         # default ports, as CI runs it
 *   TMS_E2E_FIREBASE_CONFIG=firebase.lane.json pnpm test:e2e   # another port block (untracked file)
 *   pnpm test:e2e -- --grep negative                      # extra arguments go to Playwright
 *   pnpm test:e2e -- --project v2-390                     # one project
 *   TMS_E2E_SCREENSHOTS=1 pnpm test:e2e -- e2e/v2-pages   # rewrite e2e/screenshots/
 *
 * TWO HALVES IN ONE FILE. The outer half (no `--inner`) builds `functions/lib` — the Functions
 * emulator loads the BUILT bundle, so a stale one would test yesterday's code — and then runs
 * `firebase emulators:exec` with this same script as the command. The inner half runs inside the
 * emulators, asks the emulator hub where each one actually listens, exports those ports for the
 * panel's dev server (`VITE_EMULATOR_*_PORT`, read in `apps/panel/src/lib/firebase.ts`), seeds, and
 * starts Playwright. Nothing is hard-coded to 8080 and friends, which is what lets two suites share
 * one machine with a different `--config`.
 *
 * `emulators:exec` tears the emulators down when the command exits, so every run starts from an
 * empty emulator and the seed's starting state is the only state.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PROJECT = 'demo-locapush';
const inner = process.argv.includes('--inner');
const passthrough = process.argv.slice(2).filter((arg) => arg !== '--inner' && arg !== '--');

/**
 * On Windows `pnpm` and `firebase` are `.cmd` shims, which Node only starts through a shell, and that
 * shell is cmd.exe: it joins the arguments with spaces and does not understand single quotes.
 */
const WINDOWS = process.platform === 'win32';

function run(command, args, env = process.env) {
  const result = WINDOWS
    ? spawnSync(command, args, { stdio: 'inherit', env, shell: true })
    : spawnSync(command, args, { stdio: 'inherit', env });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (!inner) {
  const built = run('pnpm', ['--filter', '@locapush/functions', 'build']);
  if (built !== 0) process.exit(built);
  const config = process.env.TMS_E2E_FIREBASE_CONFIG ?? 'firebase.json';
  /*
   * A PRIVATE TMPDIR, measured necessary on 2026-11-05. The Storage emulator keeps object bodies in
   * `os.tmpdir()/firebase/storage/blobs`, a path EVERY emulator suite on the machine shares; when
   * another suite shut down and cleaned that directory, this one's first publish died with ENOENT on
   * a blob it had just written. One directory per run makes the bodies this run's own.
   */
  const privateTmp = mkdtempSync(join(tmpdir(), 'locapush-e2e-'));
  const parts = ['node', 'scripts/e2e.mjs', '--inner', ...passthrough];
  const command = WINDOWS
    ? `"${parts.map((part) => part.replace(/"/g, '\\"')).join(' ')}"`
    : parts.map((part) => `'${part.replace(/'/g, `'\\''`)}'`).join(' ');
  const status = run(
    'firebase',
    [
      'emulators:exec',
      '--config',
      config,
      '--project',
      PROJECT,
      '--only',
      'auth,firestore,functions,storage',
      command,
    ],
    // `os.tmpdir()` reads TMPDIR on POSIX and TEMP/TMP on Windows.
    { ...process.env, TMPDIR: privateTmp, TEMP: privateTmp, TMP: privateTmp },
  );
  rmSync(privateTmp, { recursive: true, force: true });
  process.exit(status);
}

const hub = process.env.FIREBASE_EMULATOR_HUB;
if (!hub) {
  console.error('scripts/e2e.mjs --inner must run inside `firebase emulators:exec`.');
  process.exit(1);
}
const response = await fetch(`http://${hub}/emulators`);
const emulators = await response.json();
const port = (name) => String(emulators[name]?.port ?? '');

const env = {
  ...process.env,
  GCLOUD_PROJECT: PROJECT,
  TMS_FUNCTIONS_EMULATOR_HOST: `${emulators.functions.host}:${port('functions')}`,
  TMS_E2E_AUTH_PORT: port('auth'),
  TMS_E2E_FIRESTORE_PORT: port('firestore'),
  TMS_E2E_STORAGE_PORT: port('storage'),
  TMS_E2E_FUNCTIONS_PORT: port('functions'),
  TMS_E2E_PANEL_PORT: process.env.TMS_E2E_PANEL_PORT ?? '5173',
};

const seeded = run('node', ['scripts/seed-cobalt.mjs'], env);
if (seeded !== 0) process.exit(seeded);

process.exit(
  run(
    'pnpm',
    ['exec', 'playwright', 'test', '--config', 'e2e/playwright.config.ts', ...passthrough],
    env,
  ),
);
