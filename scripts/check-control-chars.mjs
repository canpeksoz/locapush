/**
 * Fail if any file git tracks contains a raw control character.
 *
 * WHY THIS EXISTS. Twice now a literal NUL byte (0x00) has been written into a
 * TypeScript file -- as a raw byte inside a template string, where the author
 * meant the `\0` escape. Measured 2026-09-11 on `functions/src/mt/worker.ts` and
 * `apps/panel/src/lib/keys.ts`, months apart, both found by accident:
 *
 *   - `file` reports such a file as `data`, not `text`.
 *   - This box's `grep` is ugrep, which treats a NUL-bearing file as binary and
 *     SKIPS IT SILENTLY: a repo-wide search for a symbol inside worker.ts
 *     returned zero hits and exited 1, with nothing on stderr.
 *
 * That is the blindness, and it is worse than one bad byte. A file grep skips is
 * invisible to every repo-wide search -- including the searches the audit
 * tooling itself runs, and including any future search for the NEXT problem. One
 * mistyped byte silently removes a source file from the repo's field of view.
 *
 * It is the second audit blindness of this shape, after the extension and
 * directory gaps in `check-tracked.mjs`. Both files are now `\0` escapes: the
 * runtime string is byte-identical and the files are text again. This check is
 * what makes a third one impossible to find by accident.
 *
 * WHICH BYTES COUNT, and why the line is drawn here:
 *   ALLOWED  0x09 TAB, 0x0A LF, 0x0D CR -- the three controls that are ordinary
 *            in a text file. CR is allowed even though this tree is LF-only,
 *            because a CRLF checkout is a legitimate working copy, not a defect,
 *            and flagging it would make the check fire on Windows for a reason
 *            that has nothing to do with the bug it is for.
 *   REJECTED every other C0 (0x00-0x1F) and 0x7F DEL. Measured against the
 *            tree: zero tracked text files contain any of them, so the line
 *            costs nothing today. That includes 0x0C FORM FEED, which some C and
 *            Lisp codebases use as a page break -- not this one, and a page break
 *            nobody can see in a diff is the same class of invisible byte.
 *
 * OUT OF SCOPE, deliberately: C1 (U+0080-U+009F), zero-width characters, and the
 * bidirectional overrides of the Trojan Source class. They are a different
 * problem with a different fix -- none of them makes grep skip the file, which is
 * the specific blindness this closes -- and this is a TRANSLATION repo whose
 * tracked data legitimately carries Arabic, Hebrew and Persian text. A bidi
 * check here would have real false positives; a C0 check has none.
 *
 * WHY BYTES AND NOT DECODED CHARACTERS. In UTF-8 a multi-byte sequence is a lead
 * byte of 0xC2-0xF4 followed by continuations of 0x80-0xBF. No byte in 0x00-0x1F
 * or 0x7F can ever appear inside one. So scanning raw bytes cannot produce a
 * false positive on valid UTF-8, needs no decoding, and -- the point -- cannot be
 * defeated by a file that is not valid UTF-8 in the first place, which is exactly
 * what a NUL-bearing file looks like to most tools.
 *
 * WHY NOT `git grep`, `file`, OR ANY BINARY HEURISTIC. Every one of them decides
 * "is this binary?" by looking for a NUL in the first 8000 bytes and then
 * declining to read the file. Using one here would reproduce the blindness in the
 * instrument built to close it. This check reads every tracked file itself.
 *
 * WHY NOT AN ALLOW LIST OF EXTENSIONS OR DIRECTORIES. That is the shape
 * `check-tracked.mjs` had to be inverted out of, after three misses that were all
 * "the place nobody had thought of". So there is no list of text extensions to
 * fall behind. Instead every file is scanned, and a file that DOES carry control
 * bytes is excused only by a CONTAINER SIGNATURE below: its leading bytes must
 * identify it as a known binary format, with a written reason. A `.ts` file
 * cannot accidentally begin with the PNG magic number, and renaming a text file
 * to `.png` does not excuse it. A new binary format in the tree makes this check
 * SPEAK rather than go quiet.
 *
 * WHY ITS OWN SCRIPT rather than folded into `check-tracked.mjs`. Different
 * subject, different cost. `check-tracked.mjs` asks "is every path on disk
 * accounted for by git", answers it from three `git ls-files` listings without
 * opening a single file, and runs in about 10 ms. This asks "what is INSIDE the
 * files git tracks" and must read all 386 of them. Merging them would put a
 * content read of the whole tree behind a path-accounting check, and collapse two
 * different failures into one exit code and one error message. They share a
 * shape, not a job.
 *
 * Run with `--self-test` to run the fixture suite alone.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

/** 0x09 TAB, 0x0A LF, 0x0D CR. See the header for why exactly these three. */
const ALLOWED = new Set([0x09, 0x0a, 0x0d]);

function isControl(byte) {
  return (byte < 0x20 || byte === 0x7f) && !ALLOWED.has(byte);
}

/**
 * Binary formats whose bytes are legitimately full of controls.
 *
 * `at` is a byte offset and `bytes` the literal that must be there; ALL entries
 * of `magic` must match. Matching on content rather than on a name is the whole
 * point: this excuses a PNG, not a file called `.png`.
 *
 * Keep these narrow, and make each one a claim about a container format that no
 * hand-authored source file could satisfy. A signature so short that source
 * could start with it would be a rubber stamp -- the self-test guards that with
 * PLAIN_TEXT_STARTS below.
 */
const BINARY_FORMATS = [
  {
    name: 'PNG',
    magic: [{ at: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }],
    why:
      'PNG image. The 8-byte signature is designed to be undetectable as text -- it opens with ' +
      '0x89 (invalid as a UTF-8 lead byte) and carries a 0x1A on purpose. Tracked PNGs here are ' +
      'the panel visual-pass screenshots under docs/ and the Flutter example app launcher icons.',
  },
  {
    name: 'RIFF/WEBP',
    magic: [
      { at: 0, bytes: [0x52, 0x49, 0x46, 0x46] }, // "RIFF"
      { at: 8, bytes: [0x57, 0x45, 0x42, 0x50] }, // "WEBP"
    ],
    why:
      'WebP image in a RIFF container. One tracked file: the design handoff thumbnail at ' +
      'design/tms-admin-panel-design/project/.thumbnail, which has no extension at all -- which ' +
      'is precisely why this check identifies formats by content and not by name. Both halves of ' +
      'the magic are required, because bare "RIFF" alone would also excuse WAV and AVI.',
  },
  {
    name: 'JPEG',
    magic: [{ at: 0, bytes: [0xff, 0xd8, 0xff] }],
    why:
      'JPEG image: the start-of-image marker FF D8, then the first segment marker FF. Tracked ' +
      'JPEGs here are the public landing page images, apps/panel/landing/img/keys.jpg and og.jpg.',
  },
  {
    name: 'ICO',
    magic: [{ at: 0, bytes: [0x00, 0x00, 0x01, 0x00] }],
    why:
      'Windows icon: a reserved 0x0000, then type 0x0001 for an icon. No text file opens with ' +
      'two NUL bytes. One tracked file: the panel favicon, apps/panel/public/favicon.ico.',
  },
];

/** How a file's first bytes are read as text, for the error message. */
function matchesFormat(buffer, format) {
  return format.magic.every(({ at, bytes }) =>
    bytes.every((byte, index) => buffer[at + index] === byte),
  );
}

function excuse(buffer) {
  return BINARY_FORMATS.find((format) => matchesFormat(buffer, format)) ?? null;
}

/**
 * Every offending byte in one buffer, with enough around it to act on.
 *
 * A filename alone is not actionable: `worker.ts` is 600 lines and the byte is
 * invisible in an editor. Line, column, byte offset and a rendered window put the
 * cursor on it.
 */
function findControlBytes(buffer, limit = 20) {
  const hits = [];
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    if (byte === 0x0a) {
      line += 1;
      lineStart = i + 1;
      continue;
    }
    if (!isControl(byte)) continue;
    if (hits.length < limit) {
      hits.push({ offset: i, byte, line, column: i - lineStart + 1, context: render(buffer, i) });
    } else {
      hits.push(null); // counted, not described
    }
  }
  return hits;
}

/**
 * The 30 bytes either side of the offending byte, with every control byte shown
 * as <0xNN> so the finding survives being printed to a terminal.
 *
 * Decoded with latin1, not utf8: the window is cut at arbitrary byte boundaries,
 * and latin1 renders every byte as exactly one character rather than turning a
 * half-sliced multi-byte sequence into a replacement char that shifts the caret
 * away from the column being reported.
 */
function render(buffer, offset) {
  const from = Math.max(0, offset - 30);
  const to = Math.min(buffer.length, offset + 31);
  let out = '';
  for (let i = from; i < to; i += 1) {
    const byte = buffer[i];
    out +=
      isControl(byte) || ALLOWED.has(byte)
        ? `<0x${byte.toString(16).padStart(2, '0')}>`
        : String.fromCharCode(byte);
  }
  return out;
}

function tracked(cwd, config = []) {
  return execFileSync('git', [...config, 'ls-files', '-z'], {
    cwd,
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
  })
    .toString('utf8')
    .split('\0')
    .filter((path) => path !== '');
}

function audit(cwd, config) {
  const paths = tracked(cwd, config);
  const offenders = [];
  const excused = [];
  const missing = [];
  for (const path of paths) {
    let buffer;
    try {
      buffer = readFileSync(join(cwd, path));
    } catch (error) {
      // Tracked but not on disk: a deletion that is not committed yet. Reported
      // rather than skipped, because "the check quietly read fewer files than it
      // claimed" is the failure mode this whole family of scripts is about.
      if (error.code === 'ENOENT') {
        missing.push(path);
        continue;
      }
      throw error;
    }
    const hits = findControlBytes(buffer);
    if (hits.length === 0) continue;
    const format = excuse(buffer);
    if (format) excused.push({ path, format });
    else offenders.push({ path, hits });
  }
  return { scanned: paths.length - missing.length, offenders, excused, missing };
}

/* ---------------------------------------------------------------------- */
/* Self-test. Runs on every invocation. Nine checks in this repo have reported */
/* success while measuring nothing, and this one's entire job is to see a byte  */
/* that every other tool in the pipeline is built to look away from.            */
/* ---------------------------------------------------------------------- */

/** Openings of real files in this tree. No signature may ever match one. */
const PLAIN_TEXT_STARTS = [
  "import { build } from 'esbuild';\n",
  '/**\n * A doc comment.\n */\n',
  '#!/bin/sh\nset -eu\n',
  '{\n  "name": "@locapush/shared"\n}\n',
  '# Heading\n\nText.\n',
  'rules_version = "2";\n',
  '<!doctype html>\n',
];

const FIXTURE_CONFIG = [
  '-c',
  'core.excludesFile=/dev/null/no-global-excludes',
  '-c',
  'init.defaultBranch=main',
];

function assert(ok, message) {
  if (!ok) {
    console.error(`check:control-chars SELF-TEST FAILED — ${message}`);
    process.exit(2);
  }
}

function selfTest() {
  // 1. The real bug, byte for byte: a NUL written into a template string. The
  //    check must find it AND say where.
  const bug = Buffer.from(`const SEP = \`a${'\0'}b\`;\n`, 'latin1');
  const found = findControlBytes(bug);
  assert(found.length === 1, `NUL in a template string: expected 1 hit, got ${found.length}`);
  assert(found[0].byte === 0x00, `expected byte 0x00, got 0x${found[0].byte.toString(16)}`);
  assert(found[0].offset === 14, `expected byte offset 14, got ${found[0].offset}`);
  assert(
    found[0].line === 1 && found[0].column === 15,
    `expected 1:15, got ${found[0].line}:${found[0].column}`,
  );
  assert(
    found[0].context.includes('<0x00>'),
    `context did not render the byte: ${found[0].context}`,
  );

  // 2. The REPAIRED form must stay clean. `\0` is a backslash and a zero -- two
  //    ordinary ASCII bytes. A check that flagged it would make the fix for the
  //    real bug impossible to land, and the fix is what is in the tree now.
  assert(
    findControlBytes(Buffer.from('const SEP = `a\\0b`;\n')).length === 0,
    'the \\0 ESCAPE was reported as a control character',
  );

  // 3. A stopped clock reads "broken" forever. Ordinary text, including tabs and
  //    CRLF, must produce nothing.
  assert(findControlBytes(Buffer.from('a\tb\r\nc\nd')).length === 0, 'tab, CR or LF was reported');

  // 4. Every rejected byte is actually rejected, and every allowed byte allowed.
  //    Written as a sweep rather than a few samples, because the interesting ones
  //    are the ones nobody thinks to sample.
  for (let byte = 0x00; byte <= 0x7f; byte += 1) {
    const want = (byte < 0x20 || byte === 0x7f) && ![0x09, 0x0a, 0x0d].includes(byte);
    assert(
      findControlBytes(Buffer.from([0x61, byte, 0x62])).length === (want ? 1 : 0),
      `byte 0x${byte.toString(16).padStart(2, '0')}: expected ${want ? '' : 'no '}report`,
    );
  }

  // 5. Valid UTF-8 must never trip it. Every continuation byte is 0x80-0xBF, so
  //    this is the claim in the header ("scanning bytes cannot false-positive on
  //    UTF-8") measured rather than asserted -- against the repo's own data, the
  //    native locale names in packages/shared/src/locales.ts.
  const utf8 = Buffer.from('Türkçe العربية 简体中文 Հայերեն אָ 😀', 'utf8');
  assert(
    findControlBytes(utf8).length === 0,
    'valid UTF-8 text was reported as containing controls',
  );

  // 6. The excuse is CONTENT-based. A real PNG header is excused; the same bytes
  //    under a .ts name are still excused (the content is what matters), and text
  //    with a NUL under a .png name is NOT -- which is the hole an extension list
  //    would have.
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0x00, 0x00, 0x00, 0x0d]),
  ]);
  assert(excuse(png)?.name === 'PNG', 'a real PNG header was not excused');
  const fakePng = Buffer.from('export const a = `x\0y`;\n', 'latin1');
  assert(excuse(fakePng) === null, 'text containing a NUL was excused by a binary signature');
  const webp = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.from([0x96, 0x70, 0x00, 0x00]),
    Buffer.from('WEBPVP8X'),
  ]);
  assert(excuse(webp)?.name === 'RIFF/WEBP', 'a real RIFF/WEBP header was not excused');
  assert(
    excuse(
      Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WAVEfmt ')]),
    ) === null,
    'bare RIFF excused a non-WebP container',
  );

  // 7. Anti-rubber-stamp: no signature may match the start of a source file.
  for (const start of PLAIN_TEXT_STARTS) {
    const reason = excuse(Buffer.from(start, 'utf8'));
    assert(
      reason === null,
      `signature ${reason?.name} excuses a plain-text file starting ${JSON.stringify(start.slice(0, 20))}`,
    );
  }

  // 8. End to end through git, because steps 1-7 never call `git ls-files` and a
  //    scanner wired to an empty file list would pass all of them.
  const dir = mkdtempSync(join(tmpdir(), 'check-control-chars-'));
  const files = {
    'src/clean.ts': Buffer.from('export const a = 1;\n'),
    'src/deep/nested/worker.ts': Buffer.from('const SEP = `a\0b`;\n', 'latin1'),
    'icon.png': png,
    'untracked.ts': Buffer.from('const B = `x\0y`;\n', 'latin1'),
  };
  execFileSync('git', [...FIXTURE_CONFIG, 'init', '-q'], { cwd: dir });
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  execFileSync('git', [...FIXTURE_CONFIG, 'add', 'src', 'icon.png'], { cwd: dir });
  const result = audit(dir, FIXTURE_CONFIG);
  assert(result.scanned === 3, `fixture: expected 3 tracked files scanned, got ${result.scanned}`);
  assert(
    result.offenders.length === 1,
    `fixture: expected 1 offender, got ${result.offenders.length}`,
  );
  assert(
    result.offenders[0].path === 'src/deep/nested/worker.ts',
    `fixture: wrong offender ${result.offenders[0].path}`,
  );
  assert(
    result.offenders[0].hits[0].offset === 14,
    `fixture: wrong offset ${result.offenders[0].hits[0].offset}`,
  );
  assert(
    result.excused.length === 1 && result.excused[0].path === 'icon.png',
    'fixture: the tracked PNG was not excused',
  );
  rmSync(dir, { recursive: true, force: true });
}

/* ---------------------------------------------------------------------- */

selfTest();
if (process.argv.includes('--self-test')) {
  console.log(
    'check:control-chars — self-test passed (offsets, the \\0 escape, a 128-byte sweep, UTF-8, 4 signature cases, 1 git fixture).',
  );
  process.exit(0);
}

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const { scanned, offenders, excused, missing } = audit(root, []);

for (const path of missing) {
  console.warn(`check:control-chars — tracked but not on disk, NOT scanned: ${path}`);
}

if (offenders.length > 0) {
  console.error(
    `\ncheck:control-chars FAILED — ${offenders.length} tracked file(s) contain raw control\n` +
      'characters. grep treats such a file as binary and SKIPS IT SILENTLY, so it is invisible\n' +
      'to every repo-wide search, including the ones the audit tooling runs.\n',
  );
  for (const { path, hits } of offenders) {
    const described = hits.filter((hit) => hit !== null);
    console.error(`  ${path} — ${hits.length} control byte(s)`);
    for (const hit of described) {
      console.error(
        `    byte offset ${hit.offset} (line ${hit.line}, column ${hit.column}): 0x${hit.byte.toString(16).padStart(2, '0')}`,
      );
      console.error(`      ${hit.context}`);
    }
    if (hits.length > described.length) {
      console.error(`    ... and ${hits.length - described.length} more, not listed`);
    }
  }
  console.error(
    '\nIf the byte was meant as an escape, write the ESCAPE: `\\0`, `\\x1b`, `\\t`. The runtime\n' +
      'string is identical and the file stays text. If the file is genuinely a binary format,\n' +
      'add its CONTAINER SIGNATURE to BINARY_FORMATS in scripts/check-control-chars.mjs WITH A\n' +
      'REASON — and match on magic bytes, never on the file name.\n',
  );
  process.exit(1);
}

console.log(
  `check:control-chars — ${scanned} tracked file(s) scanned byte by byte, none carries a raw ` +
    `control character (${excused.length} excused by ${BINARY_FORMATS.length} container signatures).`,
);
