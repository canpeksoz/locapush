/**
 * The two halves of a callable's address, held to each other across a boundary
 * no import can cross.
 *
 * WHY THIS TEST EXISTS. A callable is reached at
 * `https://{region}-{project}.cloudfunctions.net/{name}`, and the panel builds
 * that URL from two literals it cannot import: the region, because
 * `functions/src/region.ts` is inside the directory `firebase deploy` uploads on
 * its own and nothing else resolves it; and the name, because a function's
 * deployed name is its EXPORT name in `functions/src/index.ts`, which is an
 * alias, not the const it re-exports. Get either wrong and every call 404s — and
 * nothing anywhere else notices, because the Functions emulator serves all
 * regions on one port and no unit test invokes a real endpoint.
 *
 * So the files are read off disk and the literals compared, exactly as
 * `packages/shared/test/allowed-domain.test.ts` holds `firestore.rules` to
 * `ALLOWED_EMAIL_DOMAIN`. Each extraction is asserted to have found something
 * before it is compared: a regex that silently matches nothing would make two
 * `undefined`s equal and this file would be one more instrument measuring air.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENQUEUE_MT_CALLABLE, ENQUEUE_MT_TIMEOUT_MS } from '@/lib/mt';

/**
 * The repo root, found by walking up from the working directory.
 *
 * NOT from `import.meta.url`, which is how `packages/shared` does it: this suite
 * runs under jsdom, where Vite rewrites `import.meta.url` to an `http:` URL and
 * `readFileSync` refuses it ("The URL must be of scheme file"). And not a fixed
 * number of `..` segments off `process.cwd()` either, because `vitest` is
 * runnable from the repo root as well as from `apps/panel`. Walking up to the
 * workspace marker is the one form that is right from both.
 */
function repoRoot(): string {
  let at = resolve(process.cwd());
  for (;;) {
    if (existsSync(join(at, 'pnpm-workspace.yaml'))) return at;
    const up = dirname(at);
    if (up === at) throw new Error('no pnpm-workspace.yaml above the working directory');
    at = up;
  }
}

const REPO_ROOT = repoRoot();

function read(relativePath: string): string {
  return readFileSync(join(REPO_ROOT, relativePath), 'utf8');
}

function extract(source: string, pattern: RegExp, what: string): string {
  const found = pattern.exec(source);
  // Not `?? ''`: a failed match must fail the test, not quietly compare two
  // empty strings to each other.
  if (found?.[1] === undefined) throw new Error(`could not find ${what}`);
  return found[1];
}

describe('the panel addresses the callables where they are deployed', () => {
  it('uses the region the functions declare', () => {
    const deployed = extract(
      read('functions/src/region.ts'),
      /export const FUNCTION_REGION = '([^']+)'/,
      'FUNCTION_REGION in functions/src/region.ts',
    );
    const client = extract(
      read('apps/panel/src/lib/firebase.ts'),
      /export const FUNCTIONS_REGION = '([^']+)'/,
      'FUNCTIONS_REGION in apps/panel/src/lib/firebase.ts',
    );

    // The control: both sides really were found, and they are a region rather
    // than whatever the regex happened to capture.
    expect(deployed).toBe('europe-west1');
    expect(client).toBe(deployed);
  });

  it('calls the machine-translation callable by its deployed export name', () => {
    const exported = extract(
      read('functions/src/index.ts'),
      /export \{ enqueueMachineTranslationCallable as (\w+) \}/,
      'the enqueue callable’s export alias in functions/src/index.ts',
    );

    expect(exported).toBe('enqueueMachineTranslation');
    expect(ENQUEUE_MT_CALLABLE).toBe(exported);
  });

  it('waits longer for the enqueue call than the callable may run', () => {
    // 2026-11-17: the SDK's 70-second default gave up on a 263-second call and the rest of an
    // import's cells were never sent. The server's own deadline is read off disk.
    const serverSeconds = Number(
      extract(
        read('functions/src/mt/enqueue.ts'),
        /timeoutSeconds: (\d+),/,
        'timeoutSeconds in functions/src/mt/enqueue.ts',
      ),
    );
    expect(serverSeconds).toBeGreaterThanOrEqual(300);
    expect(ENQUEUE_MT_TIMEOUT_MS).toBeGreaterThan(serverSeconds * 1000);
  });
});
