/**
 * Put the emulator suite back to the seed's starting state before a spec file runs.
 *
 * WHY. `pnpm test:e2e` starts ONE emulator suite and runs every spec file against it, and each
 * golden path publishes v4 and v5, adds a key and translates it. The old-UI golden path asserts
 * "v3 is live, 50 keys, nothing unpublished" at its start, and so does the v2 one; whichever ran
 * second would otherwise start from the first one's v5. Every spec file therefore calls this in its
 * `beforeAll`, and each starts from exactly what `scripts/seed-cobalt.mjs` leaves.
 *
 * HOW. Firestore is emptied through the emulator's own reset endpoint (it exists only on the
 * emulator, and `globalSetup` has already refused anything that is not one), then the shipped seed
 * runs again: the same account (fixed Google `sub`), the 50 keys, and v1..v3 through the real
 * `publishRelease`. The Storage emulator is reset too (`POST /internal/reset`, emulator-only):
 * the publisher takes the next version from the HIGHEST of the project document, the live
 * manifest and the version folders in the bucket (`nextVersion` in `functions/src/publish/`), so
 * with an earlier spec's v5 still in the bucket the reseeded "v1" came out as v6 (measured).
 * The bucket's blobs live in this run's private TMPDIR (`scripts/e2e.mjs`), so no other suite's
 * files are touched.
 */
import { spawnSync } from 'node:child_process';
import { PROJECT } from './emulator';

export async function resetCobalt(): Promise<void> {
  const host = process.env.FIRESTORE_EMULATOR_HOST ?? '';
  if (host === '' || !PROJECT.startsWith('demo-')) {
    throw new Error('resetCobalt runs only against a demo- project on the Firestore emulator.');
  }
  const cleared = await fetch(
    `http://${host}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
  if (!cleared.ok) throw new Error(`Firestore reset: HTTP ${String(cleared.status)}`);
  const storage = process.env.FIREBASE_STORAGE_EMULATOR_HOST ?? '';
  if (storage === '') throw new Error('FIREBASE_STORAGE_EMULATOR_HOST is not set.');
  const emptied = await fetch(`http://${storage}/internal/reset`, { method: 'POST' });
  if (!emptied.ok) throw new Error(`Storage reset: HTTP ${String(emptied.status)}`);
  const seeded = spawnSync('node', ['scripts/seed-cobalt.mjs'], {
    env: process.env,
    encoding: 'utf8',
  });
  if (seeded.status !== 0) {
    throw new Error(`seed-cobalt failed:\n${seeded.stdout}\n${seeded.stderr}`);
  }
}
