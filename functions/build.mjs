// Bundling is what makes a pnpm workspace deployable.
//
// `firebase deploy` uploads the contents of the `functions/` directory and
// installs its `dependencies` in the cloud. It does not follow a `workspace:`
// symlink: a `@locapush/shared` import left as a bare specifier in the output would
// resolve to nothing once uploaded, and the deploy would fail at cold start,
// not at build time. So esbuild inlines everything that is not a genuine
// runtime dependency -- today that is nothing, from M1 on it is @locapush/shared.
//
// The SPEC cannot be uploaded either, which is the other half and was measured on
// the first real deploy (2026-09-11): Cloud Build runs `npm install` over the
// uploaded package.json and npm does not understand `workspace:`, so the build of
// all five functions failed with EUNSUPPORTEDPROTOCOL. @locapush/shared is therefore
// declared in the ROOT package.json, where pnpm links it into the root
// node_modules that esbuild, tsc and vitest all resolve through, and
// functions/package.json lists only what the cloud must really install.
//
// firebase-admin and firebase-functions stay EXTERNAL: they are declared in
// functions/package.json, Firebase installs them at deploy time, and bundling
// them would both bloat the artifact and risk two copies of the Admin SDK.
import { build } from 'esbuild';
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The connector's packages: external, and loaded only by its own chunk (assertConnectorIsLazy). */
const CONNECTOR_PACKAGES = ['@modelcontextprotocol/sdk', 'express', 'zod'];

// Chunk names change with their content, and an old chunk left here would be uploaded too.
rmSync('lib', { recursive: true, force: true });

await build({
  entryPoints: ['src/index.ts'],
  outdir: 'lib',
  // src/mcp/app.ts is imported on the connector's first request. Splitting gives it, and what only
  // it imports, a chunk of its own, so every other function's cold start skips the connector.
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  bundle: true,
  platform: 'node',
  target: 'node20',
  // package.json says "type": "module", so lib/index.js is loaded as ESM.
  format: 'esm',
  // @anthropic-ai/sdk joins them from M3: it is a real entry in
  // functions/package.json `dependencies`, so Firebase installs it in the cloud,
  // and bundling it would inline a large SDK that also reaches for optional
  // runtime pieces esbuild would have to guess about. @locapush/shared is NOT here on
  // purpose -- it is a `workspace:` symlink that no deploy can follow, so it must
  // be inlined.
  external: [
    'firebase-admin',
    'firebase-admin/*',
    'firebase-functions',
    'firebase-functions/*',
    '@anthropic-ai/sdk',
    '@anthropic-ai/sdk/*',
    // The MCP connector (src/mcp/). express is CommonJS: inlined into this ESM bundle, its
    // require() of Node's built-ins throws at the first request (assertNoDynamicRequire below).
    // zod and express stay external with the SDK, so it and src/mcp share one copy of each.
    ...CONNECTOR_PACKAGES.flatMap((name) => [name, `${name}/*`]),
  ],
  sourcemap: true,
  logLevel: 'info',
});

/* ---------------------------------------------------------------------- */
/* The deploy-time blindness this closes.                                      */
/*                                                                             */
/* Everything above is a PROMISE that @locapush/shared ends up inside lib/index.js.  */
/* Nothing was checking it. The two ways the promise breaks are both silent     */
/* here and both fatal in the cloud:                                            */
/*   1. `@locapush/shared` gets added to `external` (it was moved OUT of             */
/*      functions/package.json `dependencies` on 2026-09-11 to stop npm         */
/*      choking on `workspace:`, so nothing would install it up there) and the  */
/*      bundle ships a bare `import ... from "@locapush/shared"` that resolves to    */
/*      nothing at cold start.                                                  */
/*   2. The specifier resolves to an empty or wrong module -- a stale           */
/*      node_modules link, a `main` pointing at a file that no longer exists -- */
/*      and esbuild inlines nothing while exiting 0.                            */
/* Neither shows up in `pnpm typecheck` (tsc reads the SOURCE tree, where the   */
/* workspace link is fine) or in `pnpm test` (vitest resolves through the root  */
/* node_modules, not through lib/index.js). The first thing that would notice   */
/* is a user.                                                                   */

/**
 * Strings that prove shared CODE, not just a shared IMPORT, is in the output.
 *
 * WHY LITERALS AND NOT IDENTIFIERS. `isAllowedEmail`, `LOCALES`, `findLocale` --
 * every exported NAME is still present in the bundle when @locapush/shared is
 * external, because that is exactly what an import statement writes down. An
 * identifier check would pass in the failure case it exists to catch. Only a
 * string that lives in the BODY of a shared module distinguishes "inlined" from
 * "imported".
 *
 * WHY THESE TWO. Each is a distinctive multi-word literal from a different
 * shared module, reached through a different import chain that Cloud Functions
 * genuinely uses -- the publish path pulls in `bundle.ts` for its Cache-Control
 * headers, the MT path pulls in `locales.ts` through `findLocale`. Two chains
 * rather than one so that a partial resolution failure has nowhere to hide.
 *
 * WHY THEY CANNOT APPEAR BY ACCIDENT. `assertSharedIsInlined` re-derives that
 * claim on every build instead of trusting this comment: each literal must still
 * be present in the shared file named here (or the marker has gone stale and the
 * check is measuring nothing) and must appear NOWHERE in functions/src (or its
 * presence in the bundle would no longer prove where it came from). A future
 * hand-written `'public, max-age=31536000, immutable'` in functions/src turns
 * this red rather than quietly turning it into a tautology.
 *
 * WHY ASCII ONLY, measured 2026-09-11: esbuild's default `charset` is `ascii`, so the
 * bundle holds no non-ASCII bytes at all -- locales.ts's `nativeName: 'Azərbaycan dili'`
 * is written into lib/index.js as `Az\u0259rbaycan dili`. A non-ASCII marker would be
 * absent from the bundle for a reason that has nothing to do with inlining, and the
 * obvious "fix" for that false alarm is to weaken the check. `assertSharedIsInlined` refuses a
 * non-ASCII marker outright.
 */
const SHARED_MARKERS = [
  {
    literal: 'public, max-age=31536000, immutable',
    file: '../packages/shared/src/bundle.ts',
    symbol: 'BUNDLE_CACHE_CONTROL',
  },
  {
    literal: 'Spanish (Latin America)',
    file: '../packages/shared/src/locales.ts',
    symbol: 'LOCALES',
  },
];

function fail(lines) {
  console.error(`\nbuild FAILED — the deployable bundle does not contain @locapush/shared.\n`);
  for (const line of lines) console.error(`  ${line}`);
  console.error(
    '\nfirebase deploy uploads only functions/, and @locapush/shared is a `workspace:` link\n' +
      'that no deploy can follow. If it is not INSIDE lib/ it does not exist in\n' +
      'the cloud, and every function that imports it dies at cold start.\n' +
      'See the header of functions/build.mjs.\n',
  );
  process.exit(1);
}

function walk(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Every JavaScript file of the build: lib/index.js and its chunks. */
function outputFiles() {
  return walk('lib').filter((path) => path.endsWith('.js'));
}

function assertSharedIsInlined() {
  const bundle = outputFiles()
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');
  const functionsSource = walk('src').map((path) => [path, readFileSync(path, 'utf8')]);
  const problems = [];

  // (a) Is the instrument itself still real? A marker that no longer exists in
  //     shared, or that functions/src now also contains, measures nothing.
  for (const marker of SHARED_MARKERS) {
    if (!/^[\x20-\x7e]+$/.test(marker.literal)) {
      problems.push(
        `MARKER NOT ASCII: ${JSON.stringify(marker.literal)} — esbuild escapes non-ASCII, ` +
          'so this can never be found in the bundle. Pick an ASCII literal.',
      );
      continue;
    }
    if (!readFileSync(marker.file, 'utf8').includes(marker.literal)) {
      problems.push(
        `MARKER STALE: ${JSON.stringify(marker.literal)} is no longer in ${marker.file} ` +
          `(${marker.symbol}). Repair SHARED_MARKERS — as written this check can only fail.`,
      );
      continue;
    }
    const collision = functionsSource.find(([, text]) => text.includes(marker.literal));
    if (collision) {
      problems.push(
        `MARKER NO LONGER PROVES ANYTHING: ${JSON.stringify(marker.literal)} now also appears ` +
          `in ${collision[0]}, so finding it in the bundle would not show that ${marker.symbol} ` +
          'was inlined. Pick a different marker, or stop duplicating the shared constant.',
      );
      continue;
    }

    // (b) The measurement.
    if (!bundle.includes(marker.literal)) {
      problems.push(
        `MISSING: ${marker.symbol} from ${marker.file} — its literal ` +
          `${JSON.stringify(marker.literal)} is not in lib/.`,
      );
    }
  }

  // (c) The other half, and the exact signature of failure mode 1: an external
  //     @locapush/shared leaves the bare specifier in the output. Checked separately
  //     because it names the cause, while (b) only names the symptom.
  const leaked = bundle.match(/(?:from\s*|require\(\s*)(['"])@locapush\/shared(?:\/[^'"]*)?\1/g);
  if (leaked) {
    problems.push(
      `LEFT EXTERNAL: lib/ still imports the bare specifier — ${leaked[0]}. ` +
        'Remove @locapush/shared from the `external` list above.',
    );
  }

  if (problems.length > 0) fail(problems);
  console.log(
    `build — @locapush/shared is inlined in lib/ ` +
      `(${SHARED_MARKERS.length} markers found, no bare specifier left).`,
  );
}

assertSharedIsInlined();

/**
 * A CommonJS package inlined into this ESM bundle keeps its require() of Node's built-ins as a call
 * to esbuild's `__require` shim, and ESM has no `require`, so the shim throws "Dynamic require of
 * ... is not supported" the first time that code runs. Measured 2026-12-23: with express inlined,
 * lib/index.js imported cleanly and every test passed (vitest runs src, not lib), and the `mcp`
 * function would have crashed on its first request. Such a package belongs in `external` above and
 * in functions/package.json `dependencies`.
 */
function assertNoDynamicRequire() {
  const calls = [
    ...new Set(
      outputFiles().flatMap(
        (path) => readFileSync(path, 'utf8').match(/\b__require\d*\(\s*["'][^"']+["']\s*\)/g) ?? [],
      ),
    ),
  ];
  if (calls.length > 0) {
    console.error('\nbuild FAILED — lib/ calls require() at run time, which ESM does not have:\n');
    for (const call of calls.slice(0, 20)) console.error(`  ${call}`);
    console.error(
      '\nA CommonJS package is inlined into the ESM bundle. Add it to `external` and to\n' +
        'functions/package.json `dependencies`. See assertNoDynamicRequire in functions/build.mjs.\n',
    );
    process.exit(1);
  }
  console.log('build — no run-time require() left in lib/.');
}

assertNoDynamicRequire();

/**
 * What a cold start loads is lib/index.js and every chunk it imports statically; a chunk reached
 * only through import() loads when that code first runs. The connector's packages must stay out of
 * the first set, or every function pays for the connector at every cold start. Measured 2026-12-23
 * on the development laptop: the SDK, express and zod took 1.2 to 1.7 s to load, against 1.7 to
 * 2.9 s for firebase-admin, firebase-functions and the Anthropic SDK together.
 */
function assertConnectorIsLazy() {
  const staticImports = (text) =>
    [
      ...text.matchAll(
        /(?:^|[;\n])\s*(?:import|export)\s*(?:[\w$*{}\s,]+?\s*from\s*)?["']([^"']+)["']/g,
      ),
    ].map((match) => match[1]);
  const isConnectorPackage = (specifier) =>
    CONNECTOR_PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`));

  const loadedAtStart = new Set();
  const pending = [join('lib', 'index.js')];
  const problems = [];
  while (pending.length > 0) {
    const file = pending.pop();
    if (loadedAtStart.has(file)) continue;
    loadedAtStart.add(file);
    for (const specifier of staticImports(readFileSync(file, 'utf8'))) {
      if (specifier.startsWith('.')) pending.push(join(dirname(file), specifier));
      else if (isConnectorPackage(specifier)) problems.push(`${file} imports ${specifier}`);
    }
  }
  // The instrument: the connector's packages must still be imported somewhere, by a lazy chunk.
  const lazy = outputFiles().filter(
    (file) =>
      !loadedAtStart.has(file) &&
      staticImports(readFileSync(file, 'utf8')).some(isConnectorPackage),
  );
  if (lazy.length === 0) {
    problems.push(
      'no lazily loaded chunk imports the connector packages, so this check measures nothing',
    );
  }
  if (problems.length > 0) {
    console.error('\nbuild FAILED — every function would load the MCP connector at cold start:\n');
    for (const problem of problems) console.error(`  ${problem}`);
    console.error(
      '\nOnly src/mcp/app.ts, and modules only it imports, may import ' +
        `${CONNECTOR_PACKAGES.join(', ')}. See assertConnectorIsLazy in functions/build.mjs.\n`,
    );
    process.exit(1);
  }
  console.log(
    `build — the connector loads on its first request (${lazy.map((file) => file.replace(/\\/g, '/')).join(', ')}), ` +
      `not at cold start (${loadedAtStart.size} files).`,
  );
}

assertConnectorIsLazy();
