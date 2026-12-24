/**
 * Fail if any path on disk is neither tracked by git nor explained by a written
 * rule below.
 *
 * WHY THIS SHAPE. The first version of this check asked an allow-list question:
 * "inside these directories, with these extensions, is anything ignored?" It
 * was written after a real incident -- `.gitignore` carried a bare `lib/` rule
 * for the Cloud Functions build output, and it also matched `apps/panel/src/lib`,
 * so two source files were written, imported, tested and shipped in the built
 * bundle while git ignored them completely. `git status --porcelain | grep '^??'`
 * could never have caught it, because an IGNORED file is not an UNTRACKED file.
 *
 * That allow list then had to be widened three times, every time AFTER something
 * had already gone invisible:
 *   1. `apps/panel/src/lib/**` (the original incident).
 *   2. `packages/<pkg>/lib` and `packages/<pkg>/bin` -- a Dart package keeps its
 *      source in `lib/`, not `src/`. Measured 2026-09-10: 19 Dart files on disk,
 *      0 tracked, and this script reported nothing. The extension list already
 *      matched `.dart`; the pathspec did not.
 *   3. `packages/<pkg>/integration` and `packages/<pkg>/tool`, plus `.sh` -- three
 *      files, including the script that RUNS the M4 checkpoint, were invisible.
 * Each fix closed one hole and left behind the shape that produces the next one.
 * An allow list is a list of places you already thought of; the failure mode is
 * always the place you did not.
 *
 * So the question is inverted. Enumerate EVERY path on disk, subtract what git
 * tracks, and require each remaining path to match an explicit rule that carries
 * a written reason. There is no extension list and no directory list to fall
 * behind: a new directory name, a new file extension, a new language in the repo
 * all make the tool SPEAK rather than go quiet.
 *
 * HOW "EVERY PATH ON DISK" IS ENUMERATED. Three git lists partition the tree:
 *   - `git ls-files`                                   -> tracked (incl. staged)
 *   - `git ls-files --others --exclude-standard`       -> untracked, NOT ignored
 *   - `git ls-files --others --ignored --exclude-standard` -> ignored
 * Verified 2026-09-11 against `find . -type f -not -path './.git/*'`: 47,828
 * files on disk, and outside `node_modules` the union of the three lists differs
 * from find by exactly zero paths in either direction. (Inside `node_modules`
 * they differ, because pnpm's store is a symlink farm -- git lists symlinks as
 * entries, `find -type f` does not -- which is irrelevant here: the whole
 * directory is excused by one rule.)
 *
 * `--exclude-standard` is load-bearing and cuts both ways. On the second list it
 * means gitignored files are INVISIBLE -- which is precisely the class of bug
 * this check exists to catch -- so the third list is not optional. It is where
 * the written reasons earn their place.
 *
 * TWO MEASURED TRAPS, both of which would make this report success while reading
 * almost nothing:
 *   1. The ignored list is 50,665 paths and overflows execFileSync's default
 *      1 MB buffer with ENOBUFS before any filtering runs. `--directory`
 *      collapses a wholly-untracked directory to a single entry and brings that
 *      to 32 paths; measured 2026-09-11 it also takes the call from 290 ms to
 *      10 ms. The collapse is only safe because a rule that excuses a directory
 *      says so in its reason -- see the RUBBER STAMP note below.
 *   2. `--directory` must NOT be used on the untracked list. Collapsing there
 *      would turn "19 new Dart source files under a directory nobody tracks"
 *      into one tidy line, which is miss #2 and miss #3 reappearing in a new
 *      costume. That list is small precisely because the tree is committed.
 *
 * RUBBER STAMP. A rule like "anything under packages/ is fine" would pass
 * forever and measure nothing. CANARIES below is the guard: the self-test
 * asserts that no rule matches any of a set of real source paths. Widen a rule
 * carelessly and the self-test fails before the check can go quiet.
 *
 * Run `node scripts/check-tracked.mjs --explain` to see every excused path with
 * the reason that excused it, and `--self-test` to run the fixture suite alone.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

/**
 * Every path that is on disk but not tracked must match one of these.
 *
 * `patterns` uses a deliberately small glob, compiled by `compile()` below:
 *   - a leading `**` + `/` means "at any depth, including the repo root"
 *   - `*` matches within one path segment and does not cross `/`
 *   - a trailing `/` matches the directory entry itself and everything under it
 *   - everything else is literal
 * Keep patterns narrow. A pattern is a promise that nothing authored here will
 * ever live at that path.
 */
const RULES = [
  {
    patterns: ['.claude/worktrees/'],
    why:
      'Git worktrees that Claude Code agents check out for parallel lanes. Each is a ' +
      'separate checkout of this repository on its own branch; its work reaches this tree ' +
      'only by merge, and the directory is removed when the lane ends.',
  },
  {
    patterns: ['**/node_modules/', '.pnpm-store/'],
    why: 'pnpm-installed dependencies. Reproduced from pnpm-lock.yaml, which IS tracked.',
  },
  {
    patterns: ['apps/panel/dist/'],
    why: 'Vite build output for the panel. Regenerated by `pnpm --filter @locapush/panel build`.',
  },
  {
    patterns: ['.build/', 'packages/locapush_swift/.build/'],
    why:
      'SwiftPM build output for LocapushKit, ignored by .gitignore and ' +
      'packages/locapush_swift/.gitignore, regenerated by `swift build` and `swift test`.',
  },
  {
    patterns: ['graphify-out/'],
    why:
      'A local code-graph cache (graphify) that a developer tool writes and rebuilds after each ' +
      'commit; excluded through .git/info/exclude, so it never reaches a commit.',
  },
  {
    patterns: ['functions/lib/'],
    why:
      'esbuild output for Cloud Functions. This is the directory whose bare `lib/` rule ' +
      'in .gitignore hid apps/panel/src/lib and caused this script to exist; the rule is ' +
      'now anchored to this one path.',
  },
  {
    patterns: ['**/*.tsbuildinfo', '**/coverage/'],
    why: 'TypeScript incremental-build cache and test coverage output. Both regenerated by their tools.',
  },
  {
    patterns: ['**/*-debug.log'],
    why: 'Firebase emulator logs, written into whatever directory the emulator was started from.',
  },
  {
    patterns: ['**/.firebase/', '**/.runtimeconfig.json'],
    why: 'Firebase CLI local state. Deploy targets live in the tracked .firebaserc and firebase.json.',
  },
  {
    patterns: ['**/.env.local', '**/.env.*.local'],
    why:
      'Local secret overrides only. The public, non-secret Firebase config lives in a COMMITTED ' +
      'apps/panel/.env so the tree always says what the panel talks to.',
  },
  {
    patterns: ['packages/*/.dart_tool/', 'packages/*/build/', '**/.packages'],
    why: 'Dart/Flutter package resolution cache and build output. Regenerated by `flutter pub get` and `flutter build`.',
  },
  {
    patterns: ['packages/locapush_flutter/pubspec.lock'],
    why:
      'locapush_flutter is a published library, not an application. Dart convention is that a library ' +
      'does not pin its consumers transitively, so its lockfile is not committed. The example app ' +
      'is an application and its lockfile is NOT covered by this rule.',
  },
  {
    patterns: [
      'packages/locapush_flutter_example/.flutter-plugins-dependencies',
      'packages/locapush_flutter/.flutter-plugins-dependencies',
    ],
    why: 'Written by `flutter pub get` / `flutter test` from the pubspec; names absolute paths on this machine.',
  },
  {
    patterns: [
      'packages/locapush_flutter_example/android/app/src/main/java/',
      'packages/locapush_flutter_example/android/gradle/wrapper/gradle-wrapper.jar',
      'packages/locapush_flutter_example/android/gradlew',
      'packages/locapush_flutter_example/android/gradlew.bat',
      'packages/locapush_flutter_example/android/local.properties',
      'packages/locapush_flutter_example/android/*.iml',
      'packages/locapush_flutter_example/ios/Flutter/Generated.xcconfig',
      'packages/locapush_flutter_example/ios/Flutter/ephemeral/',
      'packages/locapush_flutter_example/ios/Flutter/flutter_export_environment.sh',
      'packages/locapush_flutter_example/ios/Runner/GeneratedPluginRegistrant.*',
    ],
    why:
      'Android and iOS scaffolding written by `flutter create`/`flutter pub get` and rewritten by ' +
      'every run: the plugin registrants, the Gradle wrapper, the IDE module file, and the SDK paths ' +
      'for this machine. Same reason .prettierignore skips ios/ and android/ -- not authored here. ' +
      'Listed path by path rather than as `android/` + `ios/` so that a hand-written file added ' +
      'beside them still fails this check.',
  },
  {
    patterns: ['perf-keys-grid.json'],
    why:
      'The working perf report, regenerated by `pnpm perf`. The two baselines that ARE evidence, ' +
      'perf-keys-grid-dev.json and perf-keys-grid-production.json, are tracked and not covered here.',
  },
  {
    patterns: ['test-results/', 'playwright-report/'],
    why:
      'Playwright output from `pnpm test:e2e` (e2e/playwright.config.ts sets outputDir): traces, ' +
      'failure screenshots and downloaded exports. Regenerated by every run; anchored at the repo ' +
      'root, which is the only place the config writes it.',
  },
  {
    patterns: ['local-exports/'],
    why:
      'Real project data exported READ ONLY from production by scripts/exportProjectReadOnly.ts ' +
      '(docs/DECISIONS.md, Item 8) to seed the emulator for a measurement. Customer content: it must ' +
      'never be committed. Anchored at the repo root, the only place the script will write.',
  },
  {
    patterns: ['local-auth/'],
    why:
      'The production sign-in saved by `pnpm e2e:prod:login` (scripts/e2e-prod-login.mjs) for the ' +
      'read-only e2e run: the Firebase Auth IndexedDB of the panel origin, which holds a refresh ' +
      'token. A credential: it must never be committed. Anchored at the repo root, the only place ' +
      'the script writes it (docs/E2E-PROD-READONLY.md).',
  },
  {
    patterns: ['**/.DS_Store'],
    why: 'Finder metadata. Written by macOS into any directory a Finder window has visited.',
  },
  {
    patterns: ['*-handoff.zip'],
    why: 'Design handoff archive. The EXTRACTED bundle under design/ is committed; the zip is the duplicate.',
  },
];

/**
 * Real source paths that must never be excused by any rule.
 *
 * Four of these are the exact files that went missing in the three historical
 * misses. If a future rule is widened until it swallows one of them, the
 * self-test fails loudly instead of this check going quiet again.
 */
const CANARIES = [
  'apps/panel/src/lib/format.ts',
  'apps/panel/src/App.tsx',
  'packages/locapush_flutter/lib/locapush_flutter.dart',
  'packages/locapush_flutter/bin/locapush.dart',
  'packages/locapush_flutter_example/integration/checkpoint_test.dart',
  'packages/locapush_flutter_example/tool/checkpoint.sh',
  'packages/shared/src/index.ts',
  'functions/src/index.ts',
  'rules-tests/firestore.test.ts',
  'scripts/check-tracked.mjs',
  'docs/perf-keys-grid.md',
  'firestore.rules',
  'pnpm-workspace.yaml',
];

/**
 * Compile one rule pattern to a RegExp.
 *
 * Deliberately not minimatch: this is a dependency-free script that runs inside
 * `pnpm lint`, and the four constructs above are the only ones the rules use.
 */
function compile(pattern) {
  let rest = pattern;
  let prefix = '^';
  if (rest.startsWith('**/')) {
    // "at any depth, including the repo root" -- so the leading directories are
    // optional. `**/node_modules/` must match `node_modules/x` as well as
    // `apps/panel/node_modules/x`.
    prefix = '^(?:.*/)?';
    rest = rest.slice(3);
  }
  const body = rest
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\\*\\\*/g, '.*')
    .replace(/\\\*/g, '[^/]*');
  // A trailing slash already ends `body` with `/`, so `.*` covers both the bare
  // directory entry git emits with --directory and any path beneath it.
  return new RegExp(rest.endsWith('/') ? `${prefix}${body}.*$` : `${prefix}${body}$`);
}

for (const rule of RULES) rule.regexes = rule.patterns.map(compile);

function excuse(path) {
  for (const rule of RULES) {
    for (let i = 0; i < rule.regexes.length; i += 1) {
      if (rule.regexes[i].test(path)) return { why: rule.why, pattern: rule.patterns[i] };
    }
  }
  return null;
}

/**
 * `config` exists for the self-test fixtures only. On the real repo the
 * developer's own core.excludesFile MUST be honoured -- a file their global
 * gitignore hides is genuinely invisible to git in their working copy, which is
 * the exact failure this check is for. Inside a fixture the same setting would
 * make the result depend on whose laptop is running it, so the fixtures point
 * core.excludesFile at a path that does not exist.
 */
function git(cwd, args, config = []) {
  return execFileSync('git', [...config, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter((line) => line !== '');
}

/**
 * The two lists that together are "on disk but not tracked by git".
 * See the header for why one collapses directories and the other must not.
 */
function enumerateUntracked(cwd, config) {
  return {
    visible: git(cwd, ['ls-files', '-z', '--others', '--exclude-standard'], config),
    ignored: git(
      cwd,
      ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'],
      config,
    ),
  };
}

function audit(cwd, config) {
  const { visible, ignored } = enumerateUntracked(cwd, config);
  const excused = [];
  const unexplained = [];
  for (const [kind, paths] of [
    ['ignored', ignored],
    ['untracked', visible],
  ]) {
    for (const path of paths) {
      const reason = excuse(path);
      if (reason) excused.push({ path, kind, ...reason });
      else unexplained.push({ path, kind });
    }
  }
  // --directory emits nested entries for some trees (measured: the example app's
  // android/.../java chain arrives as the directory AND each level below it).
  // Reporting a parent and its children as separate failures is noise.
  const parents = unexplained.filter((e) => e.path.endsWith('/')).map((e) => e.path);
  return {
    excused,
    unexplained: unexplained.filter(
      (e) => !parents.some((p) => p !== e.path && e.path.startsWith(p)),
    ),
  };
}

/* ---------------------------------------------------------------------- */
/* Self-test. Runs on every invocation, because an instrument that has never   */
/* been shown to fail is not an instrument. Eight checks in this repo have      */
/* reported success while measuring nothing; this is the one whose entire job   */
/* is to measure.                                                              */
/* ---------------------------------------------------------------------- */

/**
 * Pinned settings for every fixture git call. Without the first one the result
 * depends on whose global gitignore is installed: a developer whose
 * ~/.gitignore_global carries `build/` or `*.log` would get a different verdict
 * from the same fixture, which is the definition of an instrument you cannot
 * trust. The second only silences git's default-branch hint on stderr.
 */
const FIXTURE_CONFIG = [
  '-c',
  'core.excludesFile=/dev/null/no-global-excludes',
  '-c',
  'init.defaultBranch=main',
];

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), 'check-tracked-'));
  execFileSync('git', [...FIXTURE_CONFIG, 'init', '-q'], { cwd: dir });
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

function assert(ok, message) {
  if (!ok) {
    console.error(`check:tracked SELF-TEST FAILED — ${message}`);
    process.exit(2);
  }
}

function selfTest() {
  // 1. The glob compiler. Every rule depends on it, and a compiler that matched
  //    too much would be a silent rubber stamp.
  const cases = [
    ['**/node_modules/', 'node_modules/x', true],
    ['**/node_modules/', 'apps/panel/node_modules/a/b', true],
    ['**/node_modules/', 'node_modules/', true],
    ['**/node_modules/', 'apps/my_node_modules/x', false],
    ['**/node_modules/', 'node_modules_notreally/x', false],
    ['packages/*/build/', 'packages/locapush_flutter/build/a', true],
    ['packages/*/build/', 'packages/a/b/build/c', false],
    ['functions/lib/', 'functions/lib/index.js', true],
    ['functions/lib/', 'apps/panel/src/lib/x.ts', false],
    ['perf-keys-grid.json', 'perf-keys-grid.json', true],
    ['perf-keys-grid.json', 'perf-keys-gridXjson', false],
    ['perf-keys-grid.json', 'docs/perf-keys-grid.json', false],
  ];
  for (const [pattern, path, want] of cases) {
    assert(
      compile(pattern).test(path) === want,
      `glob ${pattern} vs ${path}: expected ${want}, got ${!want}`,
    );
  }

  // 2. No rule may excuse a real source path. This is the anti-rubber-stamp
  //    guard: widening a rule until it swallows source fails here first.
  for (const path of CANARIES) {
    const reason = excuse(path);
    assert(reason === null, `a rule excuses source path ${path} (pattern ${reason?.pattern})`);
  }

  // 3. The original incident, reconstructed: a bare `lib/` ignore line hiding a
  //    source file inside src/. The check must name it.
  const bug = fixture({
    '.gitignore': 'lib/\n',
    'src/app.ts': 'export const a = 1;\n',
    'src/lib/format.ts': 'export const b = 2;\n',
  });
  execFileSync('git', [...FIXTURE_CONFIG, 'add', '.gitignore', 'src/app.ts'], { cwd: bug });
  const hidden = audit(bug, FIXTURE_CONFIG);
  assert(
    hidden.unexplained.some((e) => e.kind === 'ignored' && e.path.startsWith('src/lib')),
    'a source file hidden by a .gitignore line was NOT reported',
  );

  // 4. A brand-new directory of untracked source -- misses #2 and #3, whose
  //    files were untracked rather than ignored and which the old allow list
  //    never looked at. No rule covers it, so no allow list needs updating.
  const fresh = fixture({
    '.gitignore': 'node_modules/\n',
    'tracked.txt': 'x\n',
    'packages/p/integration/run.sh': '#!/bin/sh\n',
    'packages/p/lib/p.dart': 'void main() {}\n',
  });
  execFileSync('git', [...FIXTURE_CONFIG, 'add', '.gitignore', 'tracked.txt'], { cwd: fresh });
  const untracked = audit(fresh, FIXTURE_CONFIG);
  for (const want of ['packages/p/integration/run.sh', 'packages/p/lib/p.dart']) {
    assert(
      untracked.unexplained.some((e) => e.kind === 'untracked' && e.path === want),
      `untracked source ${want} was NOT reported`,
    );
  }

  // 5. A tree where everything untracked IS explained must pass -- otherwise the
  //    check is a stopped clock that always reads "broken".
  const clean = fixture({
    '.gitignore': 'node_modules/\n',
    'src/app.ts': 'export const a = 1;\n',
    'node_modules/dep/index.js': 'module.exports = {};\n',
  });
  execFileSync('git', [...FIXTURE_CONFIG, 'add', '.gitignore', 'src/app.ts'], { cwd: clean });
  const green = audit(clean, FIXTURE_CONFIG);
  assert(
    green.unexplained.length === 0,
    `clean fixture reported ${green.unexplained.length} failure(s)`,
  );
  assert(green.excused.length > 0, 'clean fixture excused nothing — the ignored list was empty');

  for (const dir of [bug, fresh, clean]) rmSync(dir, { recursive: true, force: true });
}

/* ---------------------------------------------------------------------- */

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();

selfTest();
if (process.argv.includes('--self-test')) {
  console.log('check:tracked — self-test passed (glob, canaries, 2 failing fixtures, 1 clean).');
  process.exit(0);
}

const { excused, unexplained } = audit(root);

if (process.argv.includes('--explain')) {
  for (const entry of excused) {
    console.log(`${entry.path}\n  [${entry.kind}] matched ${entry.pattern}\n  ${entry.why}\n`);
  }
}

if (unexplained.length > 0) {
  console.error(
    `\ncheck:tracked FAILED — ${unexplained.length} path(s) are on disk, not tracked by git,\n` +
      'and not explained by any rule in scripts/check-tracked.mjs.\n',
  );
  for (const entry of unexplained) {
    if (entry.kind === 'ignored') {
      const rule = execFileSync('git', ['check-ignore', '-v', entry.path], {
        cwd: root,
        encoding: 'utf8',
      }).trim();
      console.error(`  IGNORED   ${entry.path}`);
      console.error(`            hidden by ${rule}`);
      // Expanded because --directory collapses a wholly-ignored directory to one
      // line, and "apps/panel/src/lib/" alone does not say which source is gone.
      if (entry.path.endsWith('/')) {
        const inside = git(root, [
          'ls-files',
          '-z',
          '--others',
          '--ignored',
          '--exclude-standard',
          '--',
          entry.path,
        ]);
        for (const file of inside.slice(0, 10)) console.error(`            contains ${file}`);
        if (inside.length > 10) console.error(`            ... and ${inside.length - 10} more`);
      }
    } else {
      console.error(`  UNTRACKED ${entry.path}`);
    }
  }
  console.error(
    '\nAn IGNORED path is invisible to `git status` and to every commit. If it is source,\n' +
      'narrow the .gitignore line that matches it — do not add a per-file exception.\n' +
      'An UNTRACKED path is visible but uncommitted: `git add` it.\n' +
      'If a path genuinely belongs outside git, add a rule to RULES in this file WITH A\n' +
      'REASON. The rules are the thing a reader audits; a pattern without a reason is\n' +
      'how the last three blind spots were built.\n',
  );
  process.exit(1);
}

console.log(
  `check:tracked — every path on disk is tracked or explained ` +
    `(${excused.length} excused by ${RULES.length} rules).`,
);
