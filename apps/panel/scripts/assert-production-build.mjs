/**
 * Prove the emitted panel bundle talks to production, not to the emulator suite.
 *
 * WHY THIS EXISTS, measured on 11 September 2026, minutes before the first
 * hosting deploy. `VITE_USE_EMULATORS=1` lived in `apps/panel/.env`, and Vite
 * loads that file in EVERY mode. So `vite build` inlined the literal, folded
 * `import.meta.env.VITE_USE_EMULATORS === '1'` to a constant true, and the
 * minifier removed the `if` entirely. The production bundle read:
 *
 *   xW[bW]!==!0&&(xW[bW]=!0,vx(gW,`http://${lW}:${String(uW.auth)}`,...),$j(_W,lW,uW.firestore),...)
 *
 * — an UNCONDITIONAL connect to 127.0.0.1. Nothing could see it. The types were
 * fine, 562 unit tests and 24 integration tests were green, oxlint was clean,
 * and `pnpm dev` worked perfectly, because dev is the case where the flag is
 * supposed to be on. The only place the defect was visible was the emitted
 * bytes, which is why this script reads them and nothing else reads them for it.
 *
 * The fix is `apps/panel/.env.development`; this file is the instrument that
 * proves the fix held, on every build, for the life of the repo.
 *
 * TWO DIRECTIONS, because one is not enough:
 *
 *   NEGATIVE — no emulator wiring survived. Guards the original defect.
 *   POSITIVE — the production Firebase config DID survive. Guards the far
 *     quieter failure where the env plumbing breaks so thoroughly that nothing
 *     is inlined at all: then the negative check passes for the wrong reason,
 *     and an instrument that cannot fail is worse than no instrument.
 *
 * MARKER CHOICE IS MEASURED, NOT REASONED. `connectFirestoreEmulator` is NOT a
 * marker: it appears exactly once in a correct bundle, inside a warning string
 * the Firestore SDK ships whether or not anything calls it. An assertion on it
 * would fail on a good build, be judged a false alarm, and be deleted — the
 * usual way a gate dies. Every marker below was verified to appear in a real
 * known-bad build (built with the flag on) and to be absent from a real good
 * one. Re-verify by hand before changing one: see DEPLOY.md.
 *
 * THE M7 CUTOVER (docs/DECISIONS.md "M7 cutover") adds two more questions about the same bytes:
 *
 *   UI DEFAULT — does the shipped flag reader read `VITE_UI_V2` as `true`? `.env.production` says
 *     it should, and a variable in the shell beats that file, so the file alone proves nothing.
 *     `TMS_EXPECT_UI_V2=off` flips the expectation for a deliberate rollback build
 *     (`VITE_UI_V2=false`); anything else is `on`.
 *   LEGACY UI — did the old route table and screens ship beside the redesign? `/legacy` serves
 *     them for two weeks after the cutover, and an old UI tree-shaken out of the bundle would be a
 *     blank `/legacy` with every other check green.
 *
 * Both were measured, not reasoned, on 2026-11-09: the default build passes, a
 * `VITE_UI_V2=false` build fails the UI-default check, the same build passes with
 * `TMS_EXPECT_UI_V2=off`, a build without `.env.production` fails, and a build whose App.tsx no
 * longer mounts the old routes fails the legacy check.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist');

/**
 * The production auth domain the bundle must carry: whatever `apps/panel/.env` (the file
 * `pnpm setup:project` writes) says, so the marker follows the project instead of naming one.
 */
const AUTH_DOMAIN = (() => {
  const env = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '.env'), 'utf8');
  const value = /^VITE_FIREBASE_AUTH_DOMAIN=(.+)$/m.exec(env)?.[1]?.trim();
  if (value === undefined || value === '') {
    throw new Error('apps/panel/.env sets no VITE_FIREBASE_AUTH_DOMAIN');
  }
  return value;
})();

/** Present in a bundle that connects to emulators; absent from one that does not. */
const EMULATOR_MARKERS = [
  {
    marker: '__tmsPanelEmulatorsConnected',
    why: 'the module-level sentinel in firebase.ts, used nowhere but inside the emulator block',
  },
  { marker: '127.0.0.1', why: 'EMULATOR_HOST' },
  { marker: 'auth:9099', why: 'the EMULATOR_PORTS map, as the minifier emits it' },
  {
    marker: '__tmsE2eHoldRole',
    why: 'the e2e hold on the role read (src/lib/e2e-hold.ts), called only in an emulator build',
  },
];

/**
 * Present only when the dev-only `/dev/ui` component gallery was bundled
 * (Milestone 1). App.tsx gates it on `import.meta.env.DEV`; a regression that
 * gated it on anything evaluated at runtime would ship the gallery, and its
 * route, to production. Verified 2026-11-05: all three appear in a build made
 * with `NODE_ENV=development vite build --mode development` (the route in the
 * entry chunk, the other two in the gallery chunk) and none in `vite build`.
 */
const DEV_ONLY_MARKERS = [
  { marker: '/dev/ui', why: 'the gallery route path in App.tsx' },
  { marker: 'locapush-dev-ui-gallery', why: 'DEV_UI_SENTINEL in src/dev/DevUiScreen.tsx' },
  { marker: 'Component gallery', why: 'the gallery page heading' },
];

/** Must be present, or the negative checks above prove nothing. */
const PRODUCTION_MARKERS = [
  { marker: AUTH_DOMAIN, why: 'the production auth domain (apps/panel/.env)' },
  { marker: 'europe-west1', why: 'the production Functions region' },
];

/**
 * Present only when the OLD UI shipped (M7 cutover: it is served at `/legacy`). Each is text only
 * an old-UI screen renders, so a bundle that kept the redesign alone carries none of them.
 * Verified 2026-11-09 present in the default build and absent from one whose App.tsx mounted the
 * v2 root alone.
 */
const LEGACY_UI_MARKERS = [
  { marker: 'Sign in with Google', why: 'the old sign-in button (routes/SignInScreen.tsx)' },
  {
    marker: ' keys match the current filters.',
    why: 'the old Keys screen count (routes/keys/KeysToolbar.tsx)',
  },
  { marker: 'New interface', why: "the old headers' way back (components/NewInterfaceLink.tsx)" },
  { marker: '/legacy', why: "LEGACY_BASENAME in src/root-choice.ts, the old router's basename" },
];

/** Present only when the redesign shipped: the v2 sign-in button (v2/pages/SignIn.tsx). */
const V2_UI_MARKERS = [{ marker: 'Continue with Google', why: 'the v2 sign-in button' }];

/**
 * The flag as the shipped code reads it.
 *
 * `uiV2(env = import.meta.env, ...)` in src/flags.ts: Vite inlines the WHOLE env object as that
 * default parameter, so the bundle carries `VITE_UI_V2:\`true\`` inside the very object the
 * reader `e.VITE_UI_V2===\`true\`` is handed. Both halves are required: the literal (what the
 * build said) and the reader (that the code which decides still compares against `true`). A
 * missing reader fails closed, because then the literal no longer says what the page does.
 */
const UI_V2_LITERAL = /VITE_UI_V2:(["'`])([^"'`]*)\1/g;
const UI_V2_READER = /\.VITE_UI_V2===(["'`])true\1/;

/** Every value the bundle's env literal gives VITE_UI_V2, and whether the reader shipped. */
function readUiV2(texts) {
  const values = new Set();
  let reader = false;
  for (const text of texts) {
    for (const match of text.matchAll(UI_V2_LITERAL)) values.add(match[2]);
    if (UI_V2_READER.test(text)) reader = true;
  }
  return { values: [...values].sort(), reader };
}

/** `on` unless the build is a deliberate rollback (`TMS_EXPECT_UI_V2=off`). */
function expectedUiV2() {
  const raw = process.env.TMS_EXPECT_UI_V2 ?? 'on';
  if (raw !== 'on' && raw !== 'off') {
    console.error(`FAIL: TMS_EXPECT_UI_V2 is ${JSON.stringify(raw)}; it is "on" or "off".`);
    process.exit(1);
  }
  return raw;
}

/** What is wrong with the flag as shipped, or null. */
function uiV2Problem({ values, reader }, expected) {
  if (!reader) {
    return (
      'the flag reader `.VITE_UI_V2===`true`` (src/flags.ts) appears in no emitted file, so the ' +
      'shipped default cannot be read from the bytes. Re-measure the marker; do not delete the check.'
    );
  }
  if (expected === 'on' && !(values.length === 1 && values[0] === 'true')) {
    return (
      `the redesign is NOT the default: the bundle gives VITE_UI_V2 ${JSON.stringify(values)}, ` +
      'not ["true"]. apps/panel/.env.production sets it; a VITE_UI_V2 in the shell overrides that ' +
      'file. For a deliberate rollback build, set TMS_EXPECT_UI_V2=off.'
    );
  }
  if (expected === 'off' && values.includes('true')) {
    return (
      `TMS_EXPECT_UI_V2=off, but the bundle gives VITE_UI_V2 ${JSON.stringify(values)}: this is ` +
      'not the rollback build. Build it with VITE_UI_V2=false.'
    );
  }
  return null;
}

/** The matcher itself is tested, so a typo in a marker cannot pass silently. */
function selfTest() {
  const knownBad =
    'var lW=`127.0.0.1`,uW={auth:9099,firestore:8080},bW=`__tmsPanelEmulatorsConnected`,' +
    'fW={authDomain:`' +
    AUTH_DOMAIN +
    '`},yW=gU(hW,`europe-west1`),' +
    'dv={path:`/dev/ui`},ds=`locapush-dev-ui-gallery`,dh=`Component gallery`,' +
    // The e2e role hold, as a `VITE_USE_EMULATORS=1 vite build` emitted it (2026-11-09).
    'Ni=`__tmsE2eHoldRole`;async function Pi(){let e=globalThis[Ni]}';
  const knownUi =
    'children:`Sign in with Google`,_=`${String(t)} keys match the current filters.`,' +
    'L=`/legacy`,N=`New interface`,v=`Continue with Google`';
  const missed = [
    ...EMULATOR_MARKERS,
    ...DEV_ONLY_MARKERS,
    ...PRODUCTION_MARKERS,
    ...LEGACY_UI_MARKERS,
    ...V2_UI_MARKERS,
  ]
    .filter(({ marker }) => !`${knownBad}${knownUi}`.includes(marker))
    .map(({ marker }) => marker);
  // The flag parser, on the shape measured in a real build (2026-11-09) and on its controls.
  const reader = 'function Ka(e){return e.VITE_UI_V2===`true`}';
  const shipped = (value) =>
    `function Ya(e={MODE:\`production\`,VITE_UI_V2:\`${value}\`},t=Ja()){}`;
  const cases = [
    { texts: [reader, shipped('true')], expected: 'on', ok: true },
    { texts: [reader, shipped('false')], expected: 'on', ok: false },
    { texts: [reader, 'function Ya(e={MODE:`production`}){}'], expected: 'on', ok: false },
    { texts: [shipped('true')], expected: 'on', ok: false },
    { texts: [reader, shipped('false')], expected: 'off', ok: true },
    { texts: [reader, shipped('true')], expected: 'off', ok: false },
  ];
  for (const [index, { texts, expected, ok }] of cases.entries()) {
    if ((uiV2Problem(readUiV2(texts), expected) === null) !== ok) {
      missed.push(`UI flag case ${String(index)} (expected ${expected}, should pass: ${ok})`);
    }
  }
  if (missed.length > 0) {
    throw new Error(
      `assert-production-build self-test failed: ${missed.join(', ')} did not match the ` +
        'known-bad reference. The marker no longer describes what the build emits, so this ' +
        'script would report success while measuring nothing. Fix the marker, not the test.',
    );
  }
}

function jsFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return jsFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

selfTest();

let files;
try {
  files = jsFiles(DIST);
} catch {
  console.error(`FAIL: no build output at ${DIST}. Run \`vite build\` first.`);
  process.exit(1);
}

if (files.length === 0) {
  console.error(`FAIL: ${DIST} contains no .js file. There is nothing to assert about.`);
  process.exit(1);
}

const sources = files.map((file) => ({
  file,
  text: readFileSync(file, 'latin1'),
  bytes: statSync(file).size,
}));

const failures = [];

for (const { marker, why } of EMULATOR_MARKERS) {
  const hits = sources.filter(({ text }) => text.includes(marker));
  if (hits.length > 0) {
    failures.push(
      `emulator wiring reached the production bundle: ${JSON.stringify(marker)} (${why}) ` +
        `found in ${hits.map(({ file }) => file.slice(DIST.length + 1)).join(', ')}`,
    );
  }
}

for (const { marker, why } of DEV_ONLY_MARKERS) {
  const hits = sources.filter(({ text }) => text.includes(marker));
  if (hits.length > 0) {
    failures.push(
      `the dev-only component gallery reached the production bundle: ${JSON.stringify(marker)} ` +
        `(${why}) found in ${hits.map(({ file }) => file.slice(DIST.length + 1)).join(', ')}`,
    );
  }
}
const galleryChunks = sources.filter(({ file }) => file.includes('DevUiScreen'));
if (galleryChunks.length > 0) {
  failures.push(
    `the dev-only component gallery was emitted as a chunk: ` +
      galleryChunks.map(({ file }) => file.slice(DIST.length + 1)).join(', '),
  );
}

for (const { marker, why } of PRODUCTION_MARKERS) {
  if (!sources.some(({ text }) => text.includes(marker))) {
    failures.push(
      `production configuration is MISSING: ${JSON.stringify(marker)} (${why}) appears in no ` +
        'emitted file. The emulator checks above therefore proved nothing.',
    );
  }
}

for (const { marker, why } of [...LEGACY_UI_MARKERS, ...V2_UI_MARKERS]) {
  if (!sources.some(({ text }) => text.includes(marker))) {
    failures.push(
      `a UI is MISSING from the bundle: ${JSON.stringify(marker)} (${why}) appears in no emitted ` +
        'file. After the M7 cutover the build ships the redesign at / and the old UI at /legacy.',
    );
  }
}

const uiV2Expected = expectedUiV2();
const uiV2Shipped = readUiV2(sources.map(({ text }) => text));
const uiV2Failure = uiV2Problem(uiV2Shipped, uiV2Expected);
if (uiV2Failure !== null) failures.push(uiV2Failure);

const total = sources.reduce((sum, { bytes }) => sum + bytes, 0);

if (failures.length > 0) {
  console.error('FAIL: the panel build is not a clean production build.\n');
  for (const failure of failures) console.error(`  - ${failure}`);
  if (failures.some((failure) => failure.startsWith('emulator wiring'))) {
    console.error(
      '\nVITE_USE_EMULATORS belongs in apps/panel/.env.development, which `vite build` does not ' +
        'read. If it is in apps/panel/.env, every build inlines it and the live panel connects to ' +
        '127.0.0.1.',
    );
  }
  process.exit(1);
}

console.log(
  `panel build points at production: ${sources.length} JS file(s), ${total} bytes, ` +
    `${EMULATOR_MARKERS.length} emulator markers absent, ${DEV_ONLY_MARKERS.length} dev-gallery ` +
    `markers absent, ${PRODUCTION_MARKERS.length} production markers present, ` +
    `redesign default ${uiV2Expected} (VITE_UI_V2 ${JSON.stringify(uiV2Shipped.values)}), ` +
    `${LEGACY_UI_MARKERS.length} legacy-UI and ${V2_UI_MARKERS.length} v2 markers present`,
);
