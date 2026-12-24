/**
 * Copy lint (redesign brief 7.8, M6 item 5): fail when user-facing text in the v2 UI uses a term
 * the product never shows a customer.
 *
 * WHAT IS SCANNED. Every `.ts` / `.tsx` file under `apps/panel/src/v2/` except tests. The old UI is
 * out of scope until M7 deletes it; widening SCAN_ROOTS then is one line.
 *
 * WHAT COUNTS AS USER-FACING. The TypeScript parser (already a root dependency) walks each file and
 * collects every JSX text node, every string literal, and every literal piece of a template
 * string, MINUS the places that are code rather than copy:
 *   - module specifiers (`import ... from './worker'`, `import('...')`, `export ... from`);
 *   - literal TYPES (`type Kind = 'routing'`), which never reach a screen;
 *   - property NAMES (`{ routing: 1 }`, `{ 'chain': 1 }`), which are keys, not text;
 *   - the `className`, `id`, `key`, `htmlFor` and `data-*` JSX attributes, and the arguments of
 *     `cn(...)` / `cva(...)` / `clsx(...)`, which are class lists and ids.
 * Everything else, `aria-label` and toast titles included, is treated as copy. Comments are not
 * strings, so they are never scanned: a comment explaining "we no longer say worker" is fine.
 *
 * THE TERMS (brief 2.4 and 7.8), each a regular expression with its reason for the shape:
 *   Secret Manager, service account(s), functions:secrets, ls-remote, bundle manifest, Unroutable,
 *   "Loading..." / "Loading…": case-insensitive substrings.
 *   worker(s), chain(s), routing: case-insensitive WORDS (`\b` before), so `engineChain` and
 *   `blockchain` pass and "3 workers" does not.
 *   PAT: case-SENSITIVE whole word, so "path" and "Pattern" pass.
 *   "Machine" as a status label: case-sensitive whole word, so the label "Machine" and
 *   "Machine translated" fail while a sentence saying "machine translation" passes.
 *
 * ALLOWLIST. A finding that is genuinely fine (a quoted error code shown inside a collapsed
 * "Technical details" block, say) is excused by an entry in ALLOW below, which MUST carry a reason
 * of at least 20 characters. An entry that excuses nothing fails the run, so the list cannot rot
 * into a set of stale exceptions nobody can audit — the same discipline as `check-tracked.mjs`.
 *
 * MODES
 *   node scripts/check-copy.mjs               self-test, then scan the v2 source (pnpm check:copy)
 *   node scripts/check-copy.mjs --self-test   the fixture suite alone
 *   node scripts/check-copy.mjs --list        print every user-facing v2 string, with file:line
 *   node scripts/check-copy.mjs --added [--design-text f]  print docs/COPY_ADDED.md (Item 4)
 *   node scripts/check-copy.mjs --bundle [d]  scan built JS in d (default apps/panel/dist/assets;
 *       `pnpm check:copy:bundle`). A CI GATE since the product ruling of 2026-11-09 (docs/DECISIONS.md),
 *       run right after `pnpm build`: every string in every emitted chunk, old UI included while
 *       it ships, our server messages from `@locapush/shared` included. Third-party library strings
 *       ("Worker" in Firebase Auth, React DOM, JSZip) are excused only by BUNDLE_ALLOW, keyed by
 *       chunk, exact text and a nearby fragment of the library's own code. Not part of `pnpm lint`
 *       only because it needs a build.
 *
 * LIVENESS. A scan that reads zero files, or extracts zero strings, fails: a moved directory must
 * not turn this check into a green no-op.
 */

import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_ROOTS = ['apps/panel/src/v2'];

/** The forbidden terms. `id` is what an ALLOW entry names. */
export const TERMS = [
  { id: 'secret-manager', re: /secret\s+manager/i },
  { id: 'service-account', re: /service\s+accounts?/i },
  { id: 'functions-secrets', re: /functions:secrets/i },
  { id: 'pat', re: /\bPATs?\b/ },
  { id: 'ls-remote', re: /ls-remote/i },
  { id: 'bundle-manifest', re: /bundle\s+manifest/i },
  { id: 'worker', re: /\bworkers?\b/i },
  { id: 'chain', re: /\bchains?\b/i },
  { id: 'routing', re: /\brouting\b/i },
  { id: 'unroutable', re: /unroutable/i },
  { id: 'machine-label', re: /\bMachine\b/ },
  { id: 'loading-ellipsis', re: /loading\s*(\.\.\.|…)/i },
];

/**
 * Excused findings. Each: `file` (repo-relative, `/`-separated), `term` (a TERMS id), `text` (a
 * substring of the offending string) and `why` (at least 20 characters). Empty on purpose.
 */
const ALLOW = [];

/**
 * Third-party strings the built bundle carries (`--bundle` only; the product ruling, 2026-11-09). These
 * are code inside libraries we ship, never shown to anybody, and we cannot reword them. Each entry
 * is keyed THREE ways, so our own copy using the same word still fails:
 *   - `chunk`: a pattern on the emitted file's name (the library's own chunk where it has one);
 *   - `text`: the EXACT extracted string (equality, not a substring), so "the worker finishes"
 *     is never excused by an entry for "worker";
 *   - `near`: a fragment of the library's own code that must sit within NEAR_CHARS of the string
 *     in the emitted file. React DOM shares the `index-*` chunk with the panel's own code, so for
 *     it the chunk alone says nothing; the `sharedworker` beside its `worker` is what pins the
 *     origin to React's resource-hint switch.
 * plus `count`, the exact number of findings the entry must excuse: a library upgrade that adds or
 * drops one fails the run, and a stale entry fails it too (same discipline as ALLOW).
 */
const NEAR_CHARS = 200;
export const BUNDLE_ALLOW = [
  {
    chunk: /^index-[\w-]+\.js$/,
    term: 'worker',
    text: 'worker',
    near: 'sharedworker',
    count: 2,
    why: "React DOM's preload/preinit switch over link `as` values (audioworklet, serviceworker, sharedworker, worker); never rendered.",
  },
  {
    chunk: /^firebase-[\w-]+\.js$/,
    term: 'worker',
    text: 'Worker',
    near: 'FirebaseCore-web',
    count: 1,
    why: "Firebase Auth's client-version switch over platform names (Browser, Worker); goes into a request header, never on screen.",
  },
  {
    chunk: /^firebase-[\w-]+\.js$/,
    term: 'worker',
    text: 'Worker',
    near: 'web-extension',
    count: 1,
    why: "Firebase Auth's platform-to-client-type switch (Node, ReactNative, Worker, Cordova, WebExtension); never on screen.",
  },
  {
    chunk: /^index\.esm-[\w-]+\.js$/,
    term: 'worker',
    text: 'Cloudflare-Workers',
    near: 'navigator.userAgent',
    count: 1,
    why: '@firebase/util compares navigator.userAgent with this literal to detect a Cloudflare Worker runtime; never on screen.',
  },
  {
    chunk: /^jszip\.min-[\w-]+\.js$/,
    term: 'worker',
    text: 'Worker',
    near: 'has already been used.',
    count: 1,
    why: "JSZip's internal stream class names itself `Worker <name>` in toString(), a debugging aid; never on screen.",
  },
  {
    chunk: /^exceljs\.min-[\w-]+\.js$/,
    term: 'worker',
    text: 'Worker',
    near: 'has already been used.',
    count: 1,
    why: 'The copy of JSZip bundled inside exceljs.min: the same stream toString() as the jszip entry; never on screen.',
  },
  {
    chunk: /^exceljs\.min-[\w-]+\.js$/,
    term: 'chain',
    text: 'Promise-chain cycle',
    near: 'rejection',
    count: 1,
    why: "core-js's Promise polyfill inside exceljs.min: the TypeError for a promise resolved with itself; a developer error, never copy.",
  },
];

const SKIP_ATTRIBUTES = new Set(['className', 'class', 'id', 'key', 'htmlFor']);
const CLASS_CALLS = new Set(['cn', 'cva', 'clsx', 'twMerge']);

function isTestFile(path) {
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) || path.split(/[\\/]/).includes('__tests__');
}

function walkFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) {
      if (name === 'node_modules') continue;
      walkFiles(full, out);
    } else if (/\.(tsx?|mts|cts)$/.test(name) && !name.endsWith('.d.ts') && !isTestFile(full)) {
      out.push(full);
    }
  }
  return out;
}

/** True when this string node is code, not copy. */
function isCodeString(node) {
  const parent = node.parent;
  if (parent === undefined) return false;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true;
  if (ts.isExternalModuleReference(parent) || ts.isLiteralTypeNode(parent)) return true;
  if (ts.isCallExpression(parent) && parent.expression.kind === ts.SyntaxKind.ImportKeyword) {
    return true;
  }
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isEnumMember(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  // `<x className="..." />`, or `className={'...'}` / `className={`...`}`.
  let up = parent;
  if (ts.isJsxExpression(up)) up = up.parent;
  if (ts.isTemplateSpan(parent) || ts.isTemplateExpression(parent)) up = parent.parent;
  if (up !== undefined && ts.isJsxAttribute(up)) {
    const name = up.name.getText();
    if (SKIP_ATTRIBUTES.has(name) || name.startsWith('data-')) return true;
  }
  // Any argument (at any depth of a conditional / array) to cn(), cva(), clsx(), and any argument
  // to console.*(): a developer log line never reaches a screen.
  for (let n = node.parent; n !== undefined; n = n.parent) {
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      CLASS_CALLS.has(n.expression.text)
    ) {
      return true;
    }
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ts.isIdentifier(n.expression.expression) &&
      n.expression.expression.text === 'console'
    ) {
      return true;
    }
    if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isJsxElement(n)) break;
  }
  return false;
}

/** Every user-facing string in one source text, with its line. */
export function extractStrings(fileName, text) {
  const kind = /\.[cm]?jsx?$/.test(fileName) ? ts.ScriptKind.JSX : ts.ScriptKind.TSX;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  return extractFrom(source, source);
}

/** The `{name}` a template substitution reads as: the last identifier of the expression. */
function slotName(expression, source) {
  const names = expression.getText(source).match(/[A-Za-z_$][\w$]*/g);
  return `{${names === null ? 'value' : names[names.length - 1]}}`;
}

/** Words that tell the reader what to do next (guideline section 7: "what happened + what to do"). */
const NEXT_STEP =
  /\b(try|retry|again|check|add|ask|reload|refresh|contact|open|go to|sign in|choose|pick|use|set|connect|fix|run|paste|upload|wait|update|enter|select|remove|turn|reconnect|undo)\b/i;

/** Sibling slots that carry an error's next step: a button row, or a link. */
const ACTION_SLOTS = new Set(['actions', 'action', 'link']);
/** Sibling slots whose literal text may carry an error's next step. */
const DETAIL_SLOTS = new Set(['description', 'detail']);

/** The literal text under a node (string literals, template pieces, JSX text), joined. */
function literalText(node) {
  const parts = [];
  const visit = (n) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isJsxText(n)) {
      parts.push(n.text);
    } else if (ts.isTemplateExpression(n)) {
      parts.push(n.head.text, ...n.templateSpans.map((s) => s.literal.text));
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return parts.join(' ');
}

/**
 * Where a string sits, for the section-7 heuristics (Item 4 follow-up). When the string is the
 * value of a JSX attribute (`<EmptyState title="…" />`) or an object property (`{ title: '…' }`),
 * through any conditional / template around it: `attr` (the attribute or property name),
 * `element` (the JSX tag, when there is one) and `nextStepNearby`, true when a sibling slot carries
 * the next step — an `actions` / `link` slot, or a `description` / `detail` whose literal text
 * names one. An error title whose description says "Reload the page." tells the reader what to
 * do; the title alone does not have to.
 */
function placeOf(node, source) {
  let n = node;
  while (
    n.parent !== undefined &&
    (ts.isConditionalExpression(n.parent) ||
      ts.isParenthesizedExpression(n.parent) ||
      ts.isJsxExpression(n.parent) ||
      ts.isTemplateSpan(n.parent) ||
      ts.isTemplateExpression(n.parent) ||
      ts.isBinaryExpression(n.parent))
  ) {
    n = n.parent;
  }
  const holder = n.parent;
  let attr;
  let element;
  let siblings;
  if (holder !== undefined && ts.isJsxAttribute(holder)) {
    attr = holder.name.getText(source);
    const owner = holder.parent.parent;
    element = owner.tagName.getText(source);
    siblings = holder.parent.properties.filter((p) => p !== holder && ts.isJsxAttribute(p));
  } else if (
    holder !== undefined &&
    ts.isPropertyAssignment(holder) &&
    holder.initializer === n &&
    ts.isObjectLiteralExpression(holder.parent)
  ) {
    attr = holder.name.getText(source);
    siblings = holder.parent.properties.filter((p) => p !== holder && ts.isPropertyAssignment(p));
  } else {
    return {};
  }
  const nextStepNearby = siblings.some((p) => {
    const name = p.name.getText(source);
    if (ACTION_SLOTS.has(name)) return true;
    return (
      DETAIL_SLOTS.has(name) &&
      p.initializer !== undefined &&
      NEXT_STEP.test(literalText(p.initializer))
    );
  });
  return { attr, ...(element === undefined ? {} : { element }), nextStepNearby };
}

/**
 * The strings under `root` (a whole file, or one declaration of it). Each entry carries `kind`
 * (`jsx` text, a `string` literal, or a `template`) and `shown`, the template with its
 * substitutions as `{name}` — the form COPY_ADDED.md prints. `text` keeps the `…` join the term
 * scan has always read.
 */
function extractFrom(source, root) {
  const out = [];
  const push = (node, value, kind, shown = value) => {
    const trimmed = value.replace(/\s+/g, ' ').trim();
    if (trimmed === '') return;
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    out.push({
      line: line + 1,
      // Character offset in the file, for the bundle allow list's `near` check (one minified line
      // holds a whole chunk, so the line alone cannot say what code a string sits in).
      start: node.getStart(source),
      text: trimmed,
      kind,
      shown: shown.replace(/\s+/g, ' ').trim(),
      ...placeOf(node, source),
    });
  };
  const visit = (node) => {
    if (ts.isJsxText(node)) {
      push(node, node.text, 'jsx');
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!isCodeString(node)) push(node, node.text, 'string');
    } else if (ts.isTemplateExpression(node)) {
      if (!isCodeString(node)) {
        // The literal pieces, joined, so "${n} workers" is read as "… workers".
        const pieces = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)];
        const shown =
          node.head.text +
          node.templateSpans.map((s) => slotName(s.expression, source) + s.literal.text).join('');
        push(node, pieces.join(' … '), 'template', shown);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return out;
}

/** Findings for a list of `{ file, line, text }`, before the allowlist. */
export function findTerms(strings) {
  const findings = [];
  for (const entry of strings) {
    for (const term of TERMS) {
      if (term.re.test(entry.text)) findings.push({ ...entry, term: term.id });
    }
  }
  return findings;
}

/** Apply the allowlist. Returns what is left, and any problem with the list itself. */
export function applyAllow(findings, allow) {
  const problems = [];
  const used = new Set();
  allow.forEach((entry, index) => {
    if (typeof entry.why !== 'string' || entry.why.trim().length < 20) {
      problems.push(
        `ALLOW[${index}] (${entry.file}, ${entry.term}) has no reason of 20+ characters`,
      );
    }
    if (!TERMS.some((t) => t.id === entry.term)) {
      problems.push(`ALLOW[${index}] names unknown term ${String(entry.term)}`);
    }
  });
  const left = findings.filter((f) => {
    const index = allow.findIndex(
      (a) => a.file === f.file && a.term === f.term && f.text.includes(a.text ?? ''),
    );
    if (index === -1) return true;
    used.add(index);
    return false;
  });
  allow.forEach((entry, index) => {
    if (!used.has(index)) {
      problems.push(`ALLOW[${index}] (${entry.file}, ${entry.term}) excuses nothing: remove it`);
    }
  });
  return { left, problems };
}

function scanFiles(files, base) {
  const strings = [];
  for (const file of files) {
    const rel = relative(base, file).split(sep).join('/');
    for (const s of extractStrings(file, readFileSync(file, 'utf8')))
      strings.push({ file: rel, ...s });
  }
  return strings;
}

export function audit(base, roots, allow) {
  const files = roots.flatMap((root) => {
    const dir = join(base, root);
    try {
      return statSync(dir).isDirectory() ? walkFiles(dir) : [];
    } catch {
      return [];
    }
  });
  const strings = scanFiles(files, base);
  const { left, problems } = applyAllow(findTerms(strings), allow);
  return { files, strings, findings: left, problems };
}

/**
 * Apply BUNDLE_ALLOW to bundle findings. `sources` maps a finding's `file` to that file's text, for
 * the `near` check. Returns what is left, how many were excused, and any problem with the list.
 */
export function applyBundleAllow(findings, sources, allow) {
  const problems = [];
  allow.forEach((entry, index) => {
    if (typeof entry.why !== 'string' || entry.why.trim().length < 20) {
      problems.push(`BUNDLE_ALLOW[${index}] (${entry.text}) has no reason of 20+ characters`);
    }
    if (!TERMS.some((t) => t.id === entry.term)) {
      problems.push(`BUNDLE_ALLOW[${index}] names unknown term ${String(entry.term)}`);
    }
    if (!(entry.chunk instanceof RegExp) || typeof entry.near !== 'string' || entry.near === '') {
      problems.push(
        `BUNDLE_ALLOW[${index}] (${entry.text}) needs a chunk pattern and a near marker`,
      );
    }
  });
  const used = allow.map(() => 0);
  const left = findings.filter((f) => {
    const name = f.file.split('/').pop() ?? f.file;
    const text = sources.get(f.file) ?? '';
    const window = text.slice(Math.max(0, f.start - NEAR_CHARS), f.start + NEAR_CHARS);
    const index = allow.findIndex(
      (a) =>
        a.term === f.term &&
        a.text === f.text &&
        a.chunk instanceof RegExp &&
        a.chunk.test(name) &&
        typeof a.near === 'string' &&
        a.near !== '' &&
        window.includes(a.near),
    );
    if (index === -1) return true;
    used[index] += 1;
    return false;
  });
  allow.forEach((entry, index) => {
    if (used[index] !== entry.count) {
      problems.push(
        `BUNDLE_ALLOW[${index}] (${entry.text} near "${entry.near}") excused ${String(used[index])} finding(s), expected ${String(entry.count)}`,
      );
    }
  });
  return { left, excused: used.reduce((a, b) => a + b, 0), problems };
}

/** Scan the `.js` files directly in `dir` (an emitted assets directory) against BUNDLE_ALLOW. */
export function bundleAudit(base, dir, allow = BUNDLE_ALLOW) {
  const files = readdirSync(join(base, dir))
    .filter((n) => n.endsWith('.js'))
    .map((n) => join(base, dir, n));
  const sources = new Map();
  const strings = [];
  for (const file of files) {
    const rel = relative(base, file).split(sep).join('/');
    const text = readFileSync(file, 'utf8');
    sources.set(rel, text);
    for (const s of extractStrings(file, text)) strings.push({ file: rel, ...s });
  }
  const all = findTerms(strings);
  const { left, excused, problems } = applyBundleAllow(all, sources, allow);
  return { files, strings, findings: left, excused, problems };
}

/* ------------------------------------------------------------- copy inventory */
/*
 * `--list` and `--added` (DECISIONS, Item 4). `--list` prints every user-facing string v2 shows,
 * with file:line; `--added` prints docs/COPY_ADDED.md, the strings that are not in the design.
 *
 * WHICH STRINGS. The extractor above also reads string literals that are code (route patterns,
 * event names, ARIA roles, icon names), so the inventory keeps a string only when it reads as copy
 * (`isCopyLike`): JSX text always; otherwise it must contain a letter, not look like a path, URL,
 * class list, identifier or constant, and be either several words or one capitalised word.
 *
 * SHARED MODULES. v2 also shows text written in `apps/panel/src/lib/**` and
 * `packages/shared/src/**` (activity sentences, error describers). Those are read by following
 * v2's imports SYMBOL BY SYMBOL: an imported name is resolved to its top-level declaration
 * (through `export ... from` barrels), its strings are read, and any other top-level name it
 * references — in the same module or imported from one of those two roots — is followed too.
 * Strings of declarations v2 never reaches are not listed.
 *
 * IN THE DESIGN. The design text is every artboard in design/export/design/artboards/*.dc.html
 * (tags, scripts, styles, comments and `{{…}}` bindings stripped; aria-label / placeholder /
 * title / alt values kept) plus any text file passed with `--design-text` (the PDF, through
 * `pdftotext`, covers the boards the zip lacks). Both sides are lower-cased, curly quotes and
 * entities straightened, whitespace collapsed and digit runs read as one number; a v2 string is
 * in the design when it occurs in that corpus as a whole-word run, each `{slot}` matching any
 * short run of text.
 */

const SHARED_ROOTS = ['apps/panel/src/lib', 'packages/shared/src'];
const ARTBOARDS = 'design/export/design/artboards';
/** Data tables, not copy: the language names are ICU/CLDR names, not words this product wrote. */
const SHARED_DATA = new Set(['packages/shared/src/locales.ts']);

/** True when an extracted string reads as copy rather than code. */
export function isCopyLike(entry) {
  const t = entry.shown ?? entry.text;
  if (!/[A-Za-z]/.test(t)) return false;
  if (entry.kind === 'jsx') return !/^&[a-z]+;$/.test(t);
  if (/^(\/|\.\/|\.\.\/|#|@|https?:|mailto:)/.test(t) || /:\/\//.test(t)) return false;
  if (/^[\w.-]+\.(ts|tsx|js|json|ya?ml|arb|xml|strings|csv|png|svg|dart|swift|kt)$/.test(t)) {
    return false;
  }
  const words = t.split(' ');
  // A class list or token list: every word lower-case code-ish, one with - : [ or /.
  if (words.every((w) => /^[a-z0-9:\-[\]/.%#()!_&>*=]+$/.test(w)) && /[-:[/]/.test(t)) {
    return false;
  }
  if (words.length === 1) {
    // One word: copy only when it is a capitalised word ("Settings", "Don't"), not a constant.
    return /^[A-Z][a-z]+[a-z'’.!?…]*$/.test(t);
  }
  if (/[{};]|=>|\(\)/.test(t.replace(/\{[A-Za-z_$][\w$]*\}/g, ''))) return false;
  return words.some((w) => /^[A-Za-z][a-z'’]+[.,!?:…]?$/.test(w));
}

function resolveModule(fromFile, spec, base) {
  let target;
  if (spec === '@locapush/shared') target = join(base, 'packages/shared/src/index');
  else if (spec.startsWith('@locapush/shared/')) {
    target = join(base, 'packages/shared/src', spec.slice('@locapush/shared/'.length));
  } else if (spec.startsWith('@/')) target = join(base, 'apps/panel/src', spec.slice(2));
  else if (spec.startsWith('.')) target = join(dirname(fromFile), spec);
  else return undefined;
  target = target.replace(/\.js$/, '');
  for (const suffix of ['.ts', '.tsx', '/index.ts', '/index.tsx', '']) {
    try {
      if (statSync(target + suffix).isFile()) return target + suffix;
    } catch {
      /* try the next suffix */
    }
  }
  return undefined;
}

const parsed = new Map();
function parse(file) {
  let source = parsed.get(file);
  if (source === undefined) {
    source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    parsed.set(file, source);
  }
  return source;
}

/** name -> { spec, imported } for every named import of a source file. */
function importsOf(source) {
  const map = new Map();
  for (const st of source.statements) {
    if (!ts.isImportDeclaration(st) || st.importClause === undefined) continue;
    const spec = st.moduleSpecifier.text;
    const bindings = st.importClause.namedBindings;
    if (bindings !== undefined && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        map.set(el.name.text, { spec, imported: (el.propertyName ?? el.name).text });
      }
    }
  }
  return map;
}

/** The top-level statements declaring `name`, and the modules a re-export of it points at. */
function declarationsOf(source, name) {
  const found = [];
  const reexports = [];
  for (const st of source.statements) {
    if (
      (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st)) &&
      st.name?.text === name
    ) {
      found.push(st);
    } else if (ts.isVariableStatement(st)) {
      if (st.declarationList.declarations.some((d) => d.name.getText(source) === name)) {
        found.push(st);
      }
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier !== undefined) {
      const spec = st.moduleSpecifier.text;
      if (st.exportClause === undefined) reexports.push({ spec, imported: name });
      else if (ts.isNamedExports(st.exportClause)) {
        for (const el of st.exportClause.elements) {
          if (el.name.text === name) {
            reexports.push({ spec, imported: (el.propertyName ?? el.name).text });
          }
        }
      }
    }
  }
  return { found, reexports };
}

function inRoots(file, base, roots) {
  const rel = relative(base, file).split(sep).join('/');
  return roots.some((r) => rel.startsWith(`${r}/`));
}

/** Strings of the shared-module declarations v2 reaches, following imports symbol by symbol. */
export function followShared(base, v2Files, roots = SHARED_ROOTS) {
  const seen = new Set();
  const strings = [];
  const include = (file, name) => {
    const id = `${file}#${name}`;
    if (seen.has(id)) return;
    seen.add(id);
    const source = parse(file);
    const { found, reexports } = declarationsOf(source, name);
    for (const r of reexports) {
      const target = resolveModule(file, r.spec, base);
      if (target !== undefined && inRoots(target, base, roots)) include(target, r.imported);
    }
    const imports = importsOf(source);
    const rel = relative(base, file).split(sep).join('/');
    for (const decl of found) {
      for (const s of extractFrom(source, decl)) strings.push({ file: rel, ...s });
      const visit = (node) => {
        if (ts.isIdentifier(node) && node.text !== name) {
          if (declarationsOf(source, node.text).found.length > 0) include(file, node.text);
          const imp = imports.get(node.text);
          if (imp !== undefined) {
            const target = resolveModule(file, imp.spec, base);
            if (target !== undefined && inRoots(target, base, roots)) {
              include(target, imp.imported);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(decl);
    }
  };
  for (const file of v2Files) {
    for (const imp of importsOf(parse(file)).values()) {
      const target = resolveModule(file, imp.spec, base);
      if (target !== undefined && inRoots(target, base, roots)) include(target, imp.imported);
    }
  }
  const seenAt = new Set();
  return strings
    .filter((s) => {
      const key = `${s.file}:${String(s.line)}:${s.shown}`;
      if (seenAt.has(key)) return false;
      seenAt.add(key);
      return true;
    })
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** Lower-case, straight quotes, entities decoded, whitespace collapsed, numbers as `#`. */
export function normalise(text) {
  return text
    .replace(/&rsquo;|&lsquo;|&#39;|&apos;|[‘’ʼ]/g, "'")
    .replace(/&ldquo;|&rdquo;|&quot;|[“”]/g, '"')
    .replace(/&middot;/g, '·')
    .replace(/&hellip;|\.\.\./g, '…')
    .replace(/&nbsp;|\u00a0/g, ' ')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\d+([.,]\d+)*/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** The visible text of one artboard: tags, scripts, styles, comments and bindings removed. */
export function artboardText(html) {
  const attrs = [...html.matchAll(/\b(?:aria-label|placeholder|title|alt)="([^"{]*)"/g)].map(
    (m) => m[1],
  );
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|helmet)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/\{\{[\s\S]*?\}\}/g, ' ')
    .replace(/<[^>]*>/g, '\n');
  return `${body}\n${attrs.join('\n')}`;
}

/** The normalised design corpus: every artboard plus the extra text files. */
export function designCorpus(base, extraFiles = []) {
  const dir = join(base, ARTBOARDS);
  const parts = readdirSync(dir)
    .filter((n) => n.endsWith('.dc.html'))
    .map((n) => artboardText(readFileSync(join(dir, n), 'utf8')));
  for (const f of extraFiles) parts.push(readFileSync(f, 'utf8'));
  // A PDF wraps sentences across lines, so the corpus is one whitespace-collapsed run.
  return ` ${parts.map((p) => normalise(p)).join(' ')} `;
}

/** True when the `{slot}`-templated string occurs in the corpus as a whole-word run. */
export function inDesign(shown, corpus) {
  const pieces = normalise(shown).split(/\{[a-z_$][\w$]*\}/);
  if (!pieces.some((p) => /[a-z]/.test(p))) return true;
  const esc = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s*');
  const nonEmpty = pieces.map((p) => p.trim()).filter((p) => p !== '');
  const first = nonEmpty[0];
  const last = nonEmpty[nonEmpty.length - 1];
  const body = nonEmpty.map(esc).join('.{0,60}?');
  const before = /^\w/.test(first) ? '\\b' : '';
  const after = /\w$/.test(last) ? '\\b' : '';
  return new RegExp(`${before}${body}${after}`).test(corpus);
}

/**
 * Guideline section 7 heuristics. Returns the rules a string MAY break (empty = ✓). They flag for
 * a human, they do not judge: a hit is listed under "Needs a look", never rewritten.
 *
 * `place` is where the string sits (`placeOf`), when known. Two readings use it, both proved on
 * the screens in the Item 4 follow-up: an error whose sibling slot carries the next step
 * (`nextStepNearby`) is not "without next step"; and the `label` of a `Skeleton*` component is
 * the screen-reader name of a skeleton — the very thing the guideline asks for instead of visible
 * "Loading..." text — so it is not flagged as "Loading" text.
 */
export function sectionSeven(shown, place = {}) {
  const t = shown.replace(/\{[A-Za-z_$][\w$]*\}/g, 'X');
  const rules = [];
  const jargon = t.match(
    /\b(locales?|bundle|manifest|firestore|firebase|callable|cloud functions?|secret|endpoint|uid|payload|schema|timestamp|null|undefined|queued?|ICU|FUNCTIONS_REGION)\b/i,
  );
  const term = TERMS.find((x) => x.re.test(t));
  if (jargon !== null) rules.push(`jargon ("${jargon[0]}")`);
  else if (term !== undefined) rules.push(`jargon (${term.id})`);
  if (/\b(you (didn't|did not|forgot|must)|invalid|not allowed|illegal)\b/i.test(t)) {
    rules.push('may blame the user');
  }
  const isError =
    /\b(fail(ed|s)?|error|couldn't|could not|can't|cannot|unable|did not|didn't|went wrong)\b/i.test(
      t,
    );
  if (isError && t.split(' ').length >= 3 && !NEXT_STEP.test(t) && place.nextStepNearby !== true) {
    rules.push('error without next step');
  }
  if (isError && /\b(was|were|been) (not )?\w+(ed|en)\b/i.test(t) && !/\bby\b/i.test(t)) {
    rules.push('passive');
  }
  const skeletonLabel = place.attr === 'label' && /^Skeleton/.test(place.element ?? '');
  if (/^loading\b/i.test(t) && !skeletonLabel) rules.push('"Loading" text (skeleton preferred)');
  const sentences = t.split(/(?<=[.!?])\s+(?=[A-Z])/).filter((x) => x.trim() !== '');
  if (sentences.length > 2) rules.push(`${String(sentences.length)} sentences (max 2)`);
  return rules;
}

/**
 * Section-7 flags a person looked at on the screen and found compliant (Item 4 follow-up), each
 * with its proof. `file` (repo-relative), `rule` (a substring of the rule label, e.g. "next
 * step"; empty = any rule), `text` (a substring of the string; empty = any string in the file)
 * and `why` (20+ characters, citing what makes it comply). An entry that excuses nothing fails
 * `--added`, so the list cannot outlive the copy it excuses — the same discipline as ALLOW.
 */
export const SECTION7_ALLOW = [
  {
    file: 'apps/panel/src/v2/pages/keys/KeysPage.tsx',
    rule: 'next step',
    text: 'did not save',
    why: 'Every "did not save" here is paired with saveFailureHint(error) (pages/keys/save-failure.ts), and every sentence that returns names the next step.',
  },
  {
    file: 'apps/panel/src/v2/pages/keys/FocusPage.tsx',
    rule: 'next step',
    text: 'did not save',
    why: 'Both toasts carry saveFailureHint(error) as their description, and every sentence that returns names the next step.',
  },
  {
    file: 'apps/panel/src/v2/pages/keys/translate/plan.ts',
    rule: 'next step',
    text: '',
    why: 'humanReason() labels one cell: in the "Needs attention" dialog, whose description says to fix them in the table, and as the tooltip of a cell that is itself the editor.',
  },
  {
    file: 'apps/panel/src/v2/pages/overview/OverviewPage.tsx',
    rule: 'next step',
    text: "can't auto translate",
    why: 'A KPI hint saying what the "Needs you" count counts, not an error; the design itself writes "Can\'t auto translate" there.',
  },
  {
    file: 'apps/panel/src/lib/mt.ts',
    rule: 'jargon',
    text: 'was not queued',
    why: 'The old UI branch of describeEnqueueFailure; v2 passes wording "v2" and gets the "did not start" sentences (test/v2-keys/copy-fixes.test.ts).',
  },
  {
    file: 'apps/panel/src/lib/import/mapping.ts',
    rule: 'jargon',
    text: 'locale',
    why: 'The old UI branch of validateMapping; v2 passes wording "v2" and says "language" (test/v2-keys/copy-fixes.test.ts).',
  },
  {
    file: 'apps/panel/src/lib/projects.ts',
    rule: 'next step',
    text: 'addMemberWrites',
    why: 'An internal invariant v2 never prints: Home shows "We couldn\'t create the project. Try again." for any create failure.',
  },
  {
    file: 'packages/shared/src/mt-provider.ts',
    rule: '',
    text: '',
    why: 'Engine refusal reasons for the worker and its logs; v2 reads only `.can`, and the Keys cell tooltip maps a stored reason through humanReason() instead of printing it.',
  },
  {
    file: 'apps/panel/src/lib/import/diff.ts',
    rule: '',
    text: '',
    why: 'Row warnings of the old import preview; the v2 import review never renders row.warning or row.skipMessage.',
  },
];

/** Apply SECTION7_ALLOW to `{ file, shown, rules }` rows; an excused row carries `excused`. */
export function applySectionSevenAllow(rows, allow = SECTION7_ALLOW) {
  const problems = [];
  const used = new Set();
  allow.forEach((entry, index) => {
    if (typeof entry.why !== 'string' || entry.why.trim().length < 20) {
      problems.push(`SECTION7_ALLOW[${index}] (${entry.file}) has no reason of 20+ characters`);
    }
  });
  const out = rows.map((row) => {
    const left = [];
    let excused;
    for (const rule of row.rules) {
      const index = allow.findIndex(
        (a) => a.file === row.file && rule.includes(a.rule) && row.shown.includes(a.text),
      );
      if (index === -1) {
        left.push(rule);
      } else {
        used.add(index);
        excused = allow[index].why;
      }
    }
    return { ...row, rules: left, ...(excused === undefined ? {} : { excused }) };
  });
  allow.forEach((entry, index) => {
    if (!used.has(index)) {
      problems.push(
        `SECTION7_ALLOW[${index}] (${entry.file}, "${entry.text}") excuses nothing: remove it`,
      );
    }
  });
  return { rows: out, problems };
}

/** The screen a v2 file belongs to, from its path; shared modules are "Shared components". */
export function screenFor(file) {
  const f = file.replace(/^apps\/panel\/src\/v2\//, '');
  const table = [
    [/^pages\/SignIn/, 'Sign in'],
    [/^pages\/Invite|^shell\/accept-invites/, 'Invite'],
    [/^pages\/Home/, 'Home'],
    [/^pages\/Onboarding/, 'Onboarding'],
    [/^palette\//, 'Palette and shortcuts'],
    [/^pages\/keys\/translate\/|^pages\/keys\/TranslateEntry/, 'Bulk translate'],
    [/^pages\/keys\/KeySheet/, 'Key sheet'],
    [/^pages\/keys\/FocusPage/, 'Focus'],
    [/^pages\/keys\/KeysMobile/, 'Phone keys'],
    [/^pages\/keys\//, 'Keys'],
    [/^pages\/overview\//, 'Overview'],
    [/^pages\/releases\//, 'Releases'],
    [/^pages\/import-export\//, 'Import and export'],
    [/^pages\/integrations\//, 'Integrations'],
    [/^pages\/settings\/LanguagesSettings/, 'Settings: languages'],
    [/^pages\/settings\/(AutoTranslationSettings|EngineKeyField)/, 'Settings: auto translation'],
    [/^pages\/settings\/DangerZoneSettings/, 'Settings: danger zone'],
    [/^pages\/settings\//, 'Settings: general'],
    [/^pages\/team\//, 'Team'],
    [/^pages\/billing\//, 'Billing'],
    [/^shell\/|^App\.tsx$|^routes\.tsx$/, 'Shell'],
  ];
  for (const [re, screen] of table) if (re.test(f)) return screen;
  return 'Shared components';
}

/** The v2 copy inventory: `{ file, line, kind, text, shown, shared }`, copy-like only. */
export function inventory(base = REPO) {
  const files = SCAN_ROOTS.flatMap((root) => walkFiles(join(base, root)));
  const own = scanFiles(files, base).map((s) => ({ ...s, shared: false }));
  const shared = followShared(base, files)
    .filter((s) => !SHARED_DATA.has(s.file))
    .map((s) => ({ ...s, shared: true }));
  return [...own, ...shared].filter(isCopyLike);
}

const SCREEN_ORDER = [
  'Shell',
  'Sign in',
  'Invite',
  'Home',
  'Onboarding',
  'Palette and shortcuts',
  'Keys',
  'Key sheet',
  'Focus',
  'Phone keys',
  'Bulk translate',
  'Overview',
  'Releases',
  'Import and export',
  'Integrations',
  'Settings: general',
  'Settings: languages',
  'Settings: auto translation',
  'Settings: danger zone',
  'Team',
  'Billing',
  'Shared components',
];

/** docs/COPY_ADDED.md as text. */
export function addedReport(strings, corpus, allow = SECTION7_ALLOW) {
  return addedReportWithProblems(strings, corpus, allow).text;
}

/** docs/COPY_ADDED.md as text, plus any problem with SECTION7_ALLOW (stale or reasonless entry). */
export function addedReportWithProblems(strings, corpus, allow = SECTION7_ALLOW) {
  const cell = (s) => s.replace(/\|/g, '\\|').replace(/`/g, "'");
  const { rows: added, problems } = applySectionSevenAllow(
    strings
      .filter((s) => !inDesign(s.shown, corpus))
      .map((s) => ({ ...s, screen: screenFor(s.file), rules: sectionSeven(s.shown, s) })),
    allow,
  );
  const sharedFiles = [...new Set(strings.filter((s) => s.shared).map((s) => s.file))].sort();
  const row = (s) =>
    `| ${cell(s.shown)} | ${s.screen} | \`${s.file}:${String(s.line)}\` | ${verdict(s)} |`;
  const verdict = (s) => {
    if (s.rules.length > 0) return s.rules.join('; ');
    return s.excused === undefined ? '✓' : `✓ (looked at: ${cell(s.excused)})`;
  };
  const head = ['| String | Screen | Where | Section 7 |', '| --- | --- | --- | --- |'];
  const flagged = added.filter((s) => s.rules.length > 0);
  const lines = [
    '# Copy added beyond the design',
    '',
    'Generated by `node scripts/check-copy.mjs --added --design-text <pdf.txt>` (DECISIONS, Item 4),',
    'where `<pdf.txt>` is `pdftotext "Locapush Redesign.pdf" -`. The ruling: copy that is not in the',
    'design is approved when it follows guideline section 7 (`design/02_DESIGN_GUIDELINE.md`).',
    'Every such string is listed here with the screen it appears on. The section-7 column is a',
    'heuristic: ✓, or the rule the string MAY break. An error has its next step when the string',
    'or a sibling slot carries one (an `actions` button row, a `link`, or a description that names',
    'the step), and a `Skeleton*` label is a screen-reader name, not visible "Loading" text. A flag',
    'a person checked on the screen and found compliant reads "✓ (looked at: why)": SECTION7_ALLOW',
    'in the script, where an entry that excuses nothing fails the run (DECISIONS, Item 4 follow-up).',
    '',
    `- User-facing strings v2 shows: **${String(strings.length)}**`,
    `- Found in the design (artboards + PDF): **${String(strings.length - added.length)}**`,
    `- Added beyond the design: **${String(added.length)}** (${String(flagged.length)} flagged)`,
    '',
    'Templated parts are written `{name}`. A string is "in the design" when it occurs in the design',
    'text with case, quotes, whitespace and numbers normalised and each `{name}` matching any text.',
    'Shared modules included (only the declarations v2 reaches through its imports):',
    '',
    ...sharedFiles.map((f) => `- \`${f}\``),
    '',
    '## Needs a look',
    '',
  ];
  if (flagged.length === 0) lines.push('Nothing flagged.');
  else lines.push(...head, ...flagged.map(row));
  for (const screen of SCREEN_ORDER) {
    const rows = added.filter((s) => s.screen === screen);
    if (rows.length === 0) continue;
    lines.push('', `## ${screen}`, '', ...head, ...rows.map(row));
  }
  return { text: `${lines.join('\n')}\n`, problems };
}

/* ------------------------------------------------------------------ self-test */

function check(ok, message) {
  if (!ok) {
    console.error(`check:copy SELF-TEST FAILED — ${message}`);
    process.exit(2);
  }
}

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), 'check-copy-'));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
}

function selfTest() {
  const dirs = [];
  try {
    // 1. POSITIVE CONTROL: every term, in every place copy lives, is caught.
    const bad = fixture({
      'v2/a.tsx': [
        'export const A = () => <p>Saved to Secret Manager</p>;',
        'export const B = () => <span aria-label="Unroutable cells" />;',
        "export const c = 'Loading...';",
        'export const d = (n: number) => `${n} workers are busy`;',
        "export const e = { title: 'Engine chain' };",
        "export const f = 'Paste your PAT here';",
        "export const g = 'Machine';",
        "export const h = 'Create a service account';",
        "export const i = 'Run firebase functions:secrets:set';",
        "export const j = 'git ls-remote failed';",
        "export const k = 'The bundle manifest is stale';",
        "export const l = 'Smart routing';",
      ].join('\n'),
    });
    dirs.push(bad);
    const caught = audit(bad, ['v2'], []);
    // Line N of the fixture must be caught by exactly the term named here. Spelled out rather
    // than derived from TERMS, so deleting or loosening a term fails this test instead of
    // shrinking it (measured: a loop over TERMS stayed green with `worker` deleted).
    const EXPECTED = [
      'secret-manager',
      'unroutable',
      'loading-ellipsis',
      'worker',
      'chain',
      'pat',
      'machine-label',
      'service-account',
      'functions-secrets',
      'ls-remote',
      'bundle-manifest',
      'routing',
    ];
    check(EXPECTED.length === 12, 'the brief lists twelve terms');
    EXPECTED.forEach((id, index) => {
      check(
        caught.findings.some((f) => f.line === index + 1 && f.term === id),
        `term ${id} was NOT caught on fixture line ${String(index + 1)}`,
      );
    });
    check(
      caught.findings.every((f) => f.file === 'v2/a.tsx' && f.line > 0),
      'finding lost its file or line',
    );

    // 2. NEGATIVE CONTROL: code that only looks like copy, and tests, pass.
    const clean = fixture({
      'v2/b.tsx': [
        "import worker from './worker';",
        "export { routing } from './routing';",
        "type Kind = 'routing' | 'chain';",
        "const map = { routing: 1, 'chain': 2 };",
        'export const C = () => <div className="chain worker" data-routing="x" id="PAT" />;',
        "export const cls = cn('worker', cond ? 'chain' : 'x');",
        "export const ok = 'Auto translated · Needs attention · path · Pattern · engineChain';",
        "export const lower = 'Uses machine translation';",
        '// A comment that says Secret Manager and worker is not copy.',
        "const lazy = import('./chain');",
        'export { worker, map, lazy };',
      ].join('\n'),
      'v2/b.test.tsx': "export const t = 'Secret Manager worker chain';",
    });
    dirs.push(clean);
    const quiet = audit(clean, ['v2'], []);
    check(
      quiet.findings.length === 0,
      `clean fixture reported: ${quiet.findings.map((f) => `${f.term}@${f.line} "${f.text}"`).join('; ')}`,
    );
    check(quiet.strings.length > 0, 'clean fixture extracted no strings at all');
    check(quiet.files.length === 1, 'a test file was scanned');

    // 3. The allowlist: a reasoned entry excuses; a reasonless or stale one is a problem.
    const one = fixture({ 'v2/c.tsx': "export const s = 'Error: chain exhausted';" });
    dirs.push(one);
    const excused = audit(
      one,
      ['v2'],
      [
        {
          file: 'v2/c.tsx',
          term: 'chain',
          text: 'chain exhausted',
          why: 'Shown verbatim inside Technical details.',
        },
      ],
    );
    check(
      excused.findings.length === 0 && excused.problems.length === 0,
      'a reasoned allow entry did not excuse',
    );
    const lazy = audit(
      one,
      ['v2'],
      [{ file: 'v2/c.tsx', term: 'chain', text: 'chain', why: 'ok' }],
    );
    check(
      lazy.problems.some((p) => p.includes('no reason')),
      'an allow entry without a reason was accepted',
    );
    const stale = audit(
      one,
      ['v2'],
      [
        {
          file: 'v2/c.tsx',
          term: 'chain',
          text: 'chain exhausted',
          why: 'Shown verbatim inside Technical details.',
        },
        {
          file: 'v2/zzz.tsx',
          term: 'worker',
          text: 'x',
          why: 'Stale entry that excuses nothing at all.',
        },
      ],
    );
    check(
      stale.problems.some((p) => p.includes('excuses nothing')),
      'a stale allow entry was accepted',
    );

    // 4. The copy inventory (--list / --added). Copy is kept, code is dropped, `{slot}`s named.
    const [tpl] = extractStrings('x.tsx', 'const s = `Published ${run.count} keys`;');
    check(tpl.shown === 'Published {count} keys', `template shown as "${tpl.shown}"`);
    const copy = (shown, kind = 'string') => isCopyLike({ shown, text: shown, kind });
    for (const yes of ['Settings', 'No keys yet', 'Published {count} keys', "Don't"]) {
      check(copy(yes), `"${yes}" was not read as copy`);
    }
    check(copy('languages', 'jsx'), 'JSX text was not read as copy');
    for (const no of ['gridcell', '/w/:ws/p/:project/*', 'min-w-0 flex-1 truncate', 'en-US']) {
      check(!copy(no), `"${no}" was read as copy`);
    }

    // 5. Shared modules: only the declarations v2 reaches, through a barrel, transitively.
    const shared = fixture({
      'apps/panel/src/v2/a.tsx': "import { said } from '@locapush/shared';\nexport const A = said;",
      'packages/shared/src/index.ts': "export { said } from './words';",
      'packages/shared/src/words.ts': [
        "const helper = () => 'Reached through a helper';",
        'export const said = () => `Shown to people ${helper()}`;',
        "export const unused = () => 'Never reached by the panel';",
      ].join('\n'),
    });
    dirs.push(shared);
    const reached = followShared(shared, [join(shared, 'apps/panel/src/v2/a.tsx')]).map(
      (s) => s.shown,
    );
    check(reached.includes('Reached through a helper'), 'a transitive helper was not followed');
    check(reached.includes('Shown to people {helper}'), 'an imported declaration was not read');
    check(!reached.includes('Never reached by the panel'), 'an unreached declaration was read');

    // 6. Design matching: case, quotes, numbers and slots normalise; whole words only.
    const corpus = ` ${normalise(artboardText('<b>12 changes</b> not published · Don’t use it · Publish'))} `;
    check(inDesign('{n} changes not published', corpus), 'a slotted string missed the design');
    check(inDesign("Don't use it", corpus), 'curly quotes did not normalise');
    check(!inDesign('Publishing', corpus), 'a partial word matched the design');
    check(!inDesign('Archive project', corpus), 'an absent string matched the design');
    check(
      artboardText('<style>p{}</style><p aria-label="Close">Hi {{t.x}}</p>').includes('Close'),
      'artboard aria-label text was dropped',
    );

    // 7. Section 7 heuristics: each rule fires on its case, and plain copy passes.
    check(sectionSeven('No keys yet').length === 0, 'plain copy was flagged');
    check(sectionSeven('Try again').length === 0, 'a next step was flagged');
    const rule = (text, part) =>
      check(
        sectionSeven(text).some((r) => r.includes(part)),
        `"${text}" did not flag ${part}`,
      );
    rule('One file per locale', 'jargon');
    rule('Could not load the team', 'next step');
    rule('The value you entered is invalid', 'blame');
    rule('Loading keys', 'Loading');
    rule('One. Two. Three.', 'sentences');
    rule('The file was rejected and failed', 'passive');
    rule('cannot produce an ICU plural', 'jargon');

    // 8. Where a string sits (Item 4 follow-up). Each reading has a control that still flags.
    const at = (src) =>
      extractStrings('x.tsx', src).map((s) => ({
        shown: s.shown,
        rules: sectionSeven(s.shown, s),
      }));
    const flagsOf = (rows, shown) => rows.find((r) => r.shown === shown)?.rules ?? ['MISSING'];
    const titled = at(
      [
        'const a = <EmptyState title="We could not load it" description="Reload the page." />;',
        'const b = <EmptyState title="We could not load this" description="Sorry." />;',
        'const c = <EmptyState title="We could not open it" actions={<Button>Go</Button>} />;',
        "const d = { title: 'That could not be read', detail: ok ? 'Try again.' : x };",
        "const e = { title: 'That could not be found', detail: x };",
      ].join('\n'),
    );
    check(
      flagsOf(titled, 'We could not load it').length === 0,
      'a description next step was missed',
    );
    check(
      flagsOf(titled, 'We could not load this').some((r) => r.includes('next step')),
      'a description WITHOUT a next step excused its title',
    );
    check(flagsOf(titled, 'We could not open it').length === 0, 'an actions slot was missed');
    check(flagsOf(titled, 'That could not be read').length === 0, 'an object detail was missed');
    check(
      flagsOf(titled, 'That could not be found').some((r) => r.includes('next step')),
      'a non-literal detail excused its title',
    );
    const loading = at(
      [
        'const a = <SkeletonGroup label="Loading keys"><Skeleton /></SkeletonGroup>;',
        'const b = <p aria-label="Loading rows">x</p>;',
      ].join('\n'),
    );
    check(flagsOf(loading, 'Loading keys').length === 0, 'a skeleton label was flagged');
    check(
      flagsOf(loading, 'Loading rows').some((r) => r.includes('Loading')),
      'a non-skeleton "Loading" label passed',
    );
    const logged = extractStrings(
      'x.ts',
      "console.error('Could not record the time', e); const s = 'Could not record it';",
    ).map((s) => s.shown);
    check(!logged.includes('Could not record the time'), 'a console.error argument was read');
    check(logged.includes('Could not record it'), 'the console control string was dropped');

    // 9. SECTION7_ALLOW: an entry excuses its rule; a stale or reasonless one is a problem.
    const rows = [
      { file: 'f.ts', shown: 'It could not be done here', rules: ['error without next step'] },
    ];
    const why = 'Shown next to a Try again button.';
    const ok = applySectionSevenAllow(rows, [
      { file: 'f.ts', rule: 'next step', text: 'done', why },
    ]);
    check(
      ok.rows[0].rules.length === 0 && ok.rows[0].excused === why && ok.problems.length === 0,
      'a reasoned SECTION7_ALLOW entry did not excuse',
    );
    const staleS7 = applySectionSevenAllow(rows, [
      { file: 'f.ts', rule: 'next step', text: 'done', why },
      { file: 'g.ts', rule: 'next step', text: '', why },
    ]);
    check(
      staleS7.problems.some((p) => p.includes('excuses nothing')),
      'a stale SECTION7_ALLOW entry was accepted',
    );
    const lazyS7 = applySectionSevenAllow(rows, [{ file: 'f.ts', rule: '', text: '', why: 'ok' }]);
    check(
      lazyS7.problems.some((p) => p.includes('no reason')),
      'a reasonless SECTION7_ALLOW entry was accepted',
    );
    const otherRule = applySectionSevenAllow(
      [{ file: 'f.ts', shown: 'One. Two. Three.', rules: ['3 sentences (max 2)'] }],
      [{ file: 'f.ts', rule: 'next step', text: '', why }],
    );
    check(otherRule.rows[0].rules.length === 1, 'an entry excused a rule it does not name');
    check(screenFor('apps/panel/src/v2/pages/keys/KeySheet.tsx') === 'Key sheet', 'screen map');
    check(screenFor('packages/shared/src/activity.ts') === 'Shared components', 'shared screen');

    // 10. BUNDLE_ALLOW (2026-11-09): a third-party string is excused only in its own chunk,
    //     by exact text, beside its own code. The same word in OUR copy still fails — in the same
    //     chunk far from the library, as a longer sentence beside it, and in another chunk.
    const pad = `var pad=${JSON.stringify('x'.repeat(NEAR_CHARS + 50))};`;
    const built = fixture({
      'assets/index-AbC1.js': [
        'function p(r){switch(r){case"sharedworker":case"worker":return 1}}',
        'var own1="the worker finishes";',
        pad,
        'var own2="worker";',
      ].join(''),
      'assets/App-Zz9.js': 'function q(r){switch(r){case"sharedworker":case"worker":return 2}}',
      'assets/firebase-Q1.js': 'function v(e){switch(e){case"Worker":return"FirebaseCore-web"}}',
    });
    dirs.push(built);
    const react = {
      chunk: /^index-[\w-]+\.js$/,
      term: 'worker',
      text: 'worker',
      near: 'sharedworker',
      count: 1,
      why: 'A library switch over link as-values, in this fixture.',
    };
    const firebase = {
      chunk: /^firebase-[\w-]+\.js$/,
      term: 'worker',
      text: 'Worker',
      near: 'FirebaseCore-web',
      count: 1,
      why: 'A library switch over platform names, in this fixture.',
    };
    const scanned = bundleAudit(built, 'assets', [react, firebase]);
    check(
      scanned.files.length === 3,
      `bundle fixture read ${String(scanned.files.length)} file(s)`,
    );
    check(scanned.excused === 2, `bundle allow excused ${String(scanned.excused)}, expected 2`);
    check(scanned.problems.length === 0, `bundle allow problems: ${scanned.problems.join('; ')}`);
    const leftOf = (file, text) =>
      scanned.findings.some((f) => f.file === `assets/${file}` && f.text === text);
    check(leftOf('index-AbC1.js', 'worker'), 'our own "worker" far from the library was excused');
    check(
      leftOf('index-AbC1.js', 'the worker finishes'),
      'our own sentence beside the library was excused (text must be EXACT)',
    );
    check(leftOf('App-Zz9.js', 'worker'), 'a "worker" in another chunk was excused');
    check(scanned.findings.length === 3, `bundle fixture left ${String(scanned.findings.length)}`);
    const wrongCount = bundleAudit(built, 'assets', [{ ...react, count: 2 }, firebase]);
    check(
      wrongCount.problems.some((p) => p.includes('expected 2')),
      'a BUNDLE_ALLOW entry excusing fewer findings than its count was accepted',
    );
    const staleBundle = bundleAudit(built, 'assets', [
      react,
      firebase,
      { ...firebase, text: 'Workers', near: 'nowhere' },
    ]);
    check(
      staleBundle.problems.some((p) => p.includes('excused 0')),
      'a stale BUNDLE_ALLOW entry was accepted',
    );
    const lazyBundle = bundleAudit(built, 'assets', [{ ...react, why: 'ok' }, firebase]);
    check(
      lazyBundle.problems.some((p) => p.includes('no reason')),
      'a reasonless BUNDLE_ALLOW entry was accepted',
    );
    for (const [index, entry] of BUNDLE_ALLOW.entries()) {
      check(
        entry.chunk instanceof RegExp && entry.near !== '' && entry.why.length >= 20,
        `BUNDLE_ALLOW[${String(index)}] is missing its chunk, near or reason`,
      );
    }
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
}

/* ----------------------------------------------------------------------- main */

function report(findings) {
  for (const f of findings)
    console.error(`  ${f.file}:${String(f.line)}  [${f.term}]  "${f.text}"`);
}

function main(argv) {
  selfTest();
  if (argv.includes('--self-test')) {
    console.log(
      `check:copy — self-test passed (${String(TERMS.length)} terms caught, clean fixture quiet, allowlist rules).`,
    );
    return 0;
  }

  const bundleAt = argv.indexOf('--bundle');
  if (bundleAt !== -1) {
    const next = argv[bundleAt + 1];
    const dir = next !== undefined && !next.startsWith('--') ? next : 'apps/panel/dist/assets';
    let result;
    try {
      result = bundleAudit(REPO, dir);
    } catch {
      console.error(`check:copy --bundle: ${dir} does not exist. Build the panel first.`);
      return 1;
    }
    const { files, strings, findings, excused, problems } = result;
    if (files.length === 0 || strings.length === 0) {
      console.error(
        `check:copy --bundle FAILED — ${String(files.length)} .js file(s), ${String(strings.length)} string(s) in ${dir}. A scan that reads nothing measures nothing.`,
      );
      return 1;
    }
    console.log(
      `check:copy --bundle: ${String(files.length)} file(s), ${String(strings.length)} string(s), ${String(findings.length)} finding(s), ${String(excused)} third-party string(s) excused by BUNDLE_ALLOW.`,
    );
    report(findings);
    for (const p of problems) console.error(`  ${p}`);
    if (findings.length > 0 || problems.length > 0) {
      console.error(
        '\ncheck:copy --bundle FAILED — the built panel carries a term the product never shows.\n' +
          'Reword our copy. Only a third-party string goes in BUNDLE_ALLOW, keyed by chunk, exact text\n' +
          'and a nearby fragment of the library itself.\n',
      );
      return 1;
    }
    return 0;
  }

  if (argv.includes('--list') || argv.includes('--added')) {
    const copy = inventory(REPO);
    if (copy.length === 0) {
      console.error('check:copy --list: extracted no copy. A list of nothing measures nothing.');
      return 1;
    }
    if (argv.includes('--added')) {
      const at = argv.indexOf('--design-text');
      const extra = at === -1 ? [] : [argv[at + 1]];
      const { text, problems } = addedReportWithProblems(copy, designCorpus(REPO, extra));
      if (problems.length > 0) {
        for (const p of problems) console.error(`check:copy --added: ${p}`);
        return 1;
      }
      process.stdout.write(text);
    } else {
      for (const s of copy) console.log(`${s.file}:${String(s.line)}  ${s.shown}`);
    }
    return 0;
  }

  const { files, strings, findings, problems } = audit(REPO, SCAN_ROOTS, ALLOW);
  if (files.length === 0 || strings.length === 0) {
    console.error(
      `check:copy FAILED — scanned ${String(files.length)} file(s) and ${String(strings.length)} string(s) under ${SCAN_ROOTS.join(', ')}. A scan that reads nothing measures nothing.`,
    );
    return 1;
  }
  if (problems.length > 0 || findings.length > 0) {
    console.error(`\ncheck:copy FAILED — user-facing text uses a term the product never shows.\n`);
    report(findings);
    for (const p of problems) console.error(`  ${p}`);
    console.error(
      '\nRewrite the copy ("Auto translated", "Needs attention", "Source changed", a skeleton instead of\n' +
        '"Loading..."). If the string is genuinely not product copy, add an entry to ALLOW in\n' +
        'scripts/check-copy.mjs WITH A REASON.\n',
    );
    return 1;
  }
  console.log(
    `check:copy — ${String(files.length)} file(s), ${String(strings.length)} string(s) under ${SCAN_ROOTS.join(', ')}: clean.`,
  );
  return 0;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv.slice(2)));
}
