/**
 * Run the Flutter SDK's own test suite, from a repo that otherwise never touches Dart.
 *
 * WHY IT EXISTS, found 2026-09-15. A claim about SDK behaviour — that a locale absent from the
 * manifest would be mishandled, so the publisher must ship an empty file for it — was checked by
 * reading the Dart and then by running `flutter test` BY HAND. Until that moment nothing in this
 * repo had ever run those tests: `pnpm test` covers shared, functions, the panel and the rules, and
 * stops there; there is no CI in this repository at all. `packages/locapush_flutter/test` held 154
 * passing tests that no gate had ever executed, and the package README's "147 tests" had been
 * counted rather than run.
 *
 * A suite nobody runs is documentation with a `test` extension. This makes running it one command.
 *
 * FLUTTER IS NOT ON THE PATH on this machine — it lives in `~/flutter/bin` — so this looks for it
 * rather than assuming, and SAYS WHICH ONE IT FOUND. It SKIPS LOUDLY when there is none: a machine
 * without Flutter must not report a silent pass for a suite it did not run.
 */

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PACKAGE = fileURLToPath(new URL('../packages/locapush_flutter', import.meta.url));

/**
 * On Windows the runnable entry point is `flutter.bat`: the extensionless `flutter` next to it is a
 * POSIX shell script that `spawnSync` cannot execute, and Node only runs a `.bat` through a shell.
 */
const WINDOWS = process.platform === 'win32';

/** In PATH order first, then the places a Flutter install actually lands on macOS. */
function findFlutter() {
  const onPath = WINDOWS
    ? spawnSync('where', ['flutter.bat'], { encoding: 'utf8' })
    : spawnSync('which', ['flutter'], { encoding: 'utf8' });
  if (onPath.status === 0) return onPath.stdout.split(/\r?\n/)[0].trim();
  for (const candidate of [
    join(homedir(), 'flutter/bin/flutter'),
    '/opt/flutter/bin/flutter',
    '/usr/local/bin/flutter',
    '/opt/homebrew/bin/flutter',
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

const flutter = findFlutter();

if (flutter === undefined) {
  console.error(
    '\n!!! SDK TESTS NOT RUN, NOTHING WAS VERIFIED: no `flutter` on the PATH and none at the usual\n' +
      '!!! install locations. Install Flutter, or run `flutter test` in packages/locapush_flutter\n' +
      '!!! yourself. This is a SKIP announced as one — it is not a pass.\n',
  );
  process.exit(1);
}

console.log(`  using ${flutter}`);
const result = WINDOWS
  ? spawnSync(`"${flutter}"`, ['test'], { cwd: PACKAGE, stdio: 'inherit', shell: true })
  : spawnSync(flutter, ['test'], { cwd: PACKAGE, stdio: 'inherit' });
process.exit(result.status ?? 1);
