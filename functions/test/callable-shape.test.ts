/**
 * Two rules every callable in this codebase is held to, enforced over the SOURCE.
 *
 * WHY OVER THE SOURCE AND NOT BY CALLING THEM. A callable cannot be invoked without a Functions
 * runtime, and what is wrong in both cases below is the SHAPE of the declaration rather than a
 * behaviour a call would expose. `packages/shared/test/allowed-domain.test.ts` reads
 * `firestore.rules` off disk for the same reason, so this is a second use of an established
 * instrument. Both rules follow that file's discipline: assert the COUNT before the value, and
 * prove the extractor is sensitive by feeding it a source that violates the rule.
 *
 * ---------------------------------------------------------------------------------------------
 * RULE 1 — AUTHORIZE FIRST, PARSE SECOND.
 *
 * Rules cannot protect a callable: these functions run on the Admin SDK, which bypasses
 * `firestore.rules` and `storage.rules` entirely, so the check inside the handler is the whole
 * enforcement. Measured in production on 2026-09-15, with no credentials at all,
 * `enqueueMachineTranslation` answered `400 "cells must be an array"` — it parsed before it
 * authorized, the opposite order from `publish/callables.ts`, whose header states the rule and the
 * reason. Nothing was written and no project data leaked, so it was a schema leak rather than an
 * access hole; what makes it worth a test is that TWO CALLABLES DISAGREED ABOUT A SECURITY-SHAPED
 * RULE AND NOTHING NOTICED. A rule only one of them follows is a coincidence.
 *
 * The one thing allowed before the gate is reading the project id, because the gate needs it to
 * know what to check — see {@link ALLOWED_BEFORE_THE_GATE}.
 *
 * ---------------------------------------------------------------------------------------------
 * RULE 2 — `invoker` MUST NOT APPEAR ON A CALLABLE'S OPTIONS.
 *
 * This one is here because of what it would look like in review. Measured on 2026-09-15, in
 * firebase-tools 15.6.0's own `lib/deploy/functions/release/fabricator.js`: `createV2Function`
 * sets the public invoker binding for a callable unconditionally, and `updateV2Function` has NO
 * callable branch at all — so for a v2 callable the binding is written exactly once, at creation,
 * and no later deploy re-applies it. A deploy that creates the function and then dies before that
 * line leaves it permanently unreachable, which is what happened to `publishRelease` and
 * `rollbackRelease` between 2026-09-11 and 2026-09-15: publish and rollback never worked in
 * production and nothing detected it.
 *
 * The obvious fix is to declare the invoker in source. It does not work, and it does not fail
 * either: `CallableOptions extends HttpsOptions`, so `invoker: 'public'` TYPE-CHECKS, while
 * firebase-functions 7.3.2 emits `callableTrigger: {}` and never serialises the option, and the
 * CLI has no callable branch to read it with. A line that compiles, reads like the fix, and does
 * nothing is the exact failure this repo keeps writing down, so something has to object when
 * somebody types it. This test is that objection; `pnpm check:callables` is what actually measures
 * the deployed state.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

/** How many callables this codebase declares. Asserted before anything is read out of them. */
// 20 since 2026-11-09: `registerCompany` and `removeCompany` (company domains).
const EXPECTED_CALLABLES = 20;

/**
 * What a handler may call BEFORE its authorization call.
 *
 * Deliberately tiny, and every entry earns its place: the project id (the gate's own input), the
 * identity off the verified token, the Firestore handle the gate reads through, and a clock. A
 * validator does not belong here — that is the rule.
 */
const ALLOWED_BEFORE_THE_GATE = new Set([
  'requireProjectId',
  // The workspace callables' gate input, the same role the project id plays for the others.
  'requireWorkspaceId',
  'enqueueProjectId',
  'callerOf',
  'identityOf',
  'getFirestore',
  'now',
]);

/** The authorization calls. A handler with none of them is a world-writable endpoint. */
const GATES = [
  'assertProjectMember',
  'authorizeCaller',
  // M2/M6: the workspace-aware gates in `workspaces/authorize.ts`.
  'assertProjectCapability',
  'assertWorkspaceCaller',
  'assertSignedInCaller',
  // Item 5a: workspace-only editor gate for `recordImport`.
  'assertProjectEditor',
];

/**
 * Comments and string literals removed, so the scanners below read CODE.
 *
 * NOT A REFINEMENT — the first version of this file failed on `mt/enqueue.ts` and named
 * `initializeApp` as running before the gate. It does not: the handler carries a comment that
 * SAYS `initializeApp()`, explaining why the Firestore handle is resolved inside the handler. An
 * extractor that reads prose as code is the failure this repo keeps writing down, and the
 * sensitivity control below could never have caught it, because that control feeds it code.
 *
 * It also makes rule 2 usable: the word `invoker` has to stay writable in a comment saying why it
 * must not be written in an option.
 */
export function stripNonCode(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

interface Callable {
  file: string;
  /** The handler body: from the arrow's `{` to its matching `}`. */
  body: string;
}

/**
 * Every `onCall(...)` in the tree, with its handler body.
 *
 * The body is found by matching braces from the arrow rather than by a regex over the whole call,
 * because a handler contains braces, template literals and object literals, and a regex that tried
 * to span it would stop at the first `}` and silently measure a fragment.
 */
export function findCallables(source: string, file = '<inline>'): Callable[] {
  const found: Callable[] = [];
  // `onCall` followed by `(` or `<`, so an import line and a mention in a comment are not read as
  // declarations. Without it this found 8 where the tree has 4, and half of them were prose.
  for (const match of source.matchAll(/\bonCall\s*[(<]/g)) {
    const arrow = source.indexOf('=>', match.index);
    if (arrow === -1) continue;
    const open = source.indexOf('{', arrow);
    if (open === -1) continue;
    let depth = 0;
    let end = -1;
    for (let i = open; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) continue;
    found.push({ file, body: stripNonCode(source.slice(open, end + 1)) });
  }
  return found;
}

/** The calls a handler makes before it reaches its gate, or `undefined` when it has no gate. */
export function callsBeforeTheGate(body: string): string[] | undefined {
  const gateAt = GATES.map((gate) => body.indexOf(`${gate}(`))
    .filter((index) => index !== -1)
    .sort((a, b) => a - b)[0];
  if (gateAt === undefined) return undefined;
  const before = body.slice(0, gateAt);
  const offenders: string[] = [];
  for (const call of before.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = call[1];
    if (name === undefined) continue;
    // Language constructs, not calls.
    if (['if', 'for', 'while', 'switch', 'catch', 'return', 'await', 'function'].includes(name)) {
      continue;
    }
    if (ALLOWED_BEFORE_THE_GATE.has(name)) continue;
    offenders.push(name);
  }
  return offenders;
}

// Relative paths are normalised to `/` so the expected set below reads the same on Windows,
// where `join` produces `engine-keys\callables.ts`.
const CALLABLES = sourceFiles(SRC).flatMap((file) =>
  findCallables(readFileSync(file, 'utf8'), file.slice(SRC.length + 1).replaceAll('\\', '/')),
);

describe('every callable authorizes before it parses', () => {
  it('found every callable in the tree, so the rule below is not measuring an empty set', () => {
    expect(CALLABLES).toHaveLength(EXPECTED_CALLABLES);
    expect(new Set(CALLABLES.map((callable) => callable.file))).toEqual(
      new Set([
        'engine-keys/callables.ts',
        'mt/enqueue.ts',
        'projects/callables.ts',
        'publish/callables.ts',
        'runs/callables.ts',
        'serving/callables.ts',
        'workspaces/callables.ts',
      ]),
    );
  });

  it.each(
    CALLABLES.map((callable, index) => [`${callable.file} #${String(index)}`, callable] as const),
  )('%s authorizes before it does anything else', (_name, callable) => {
    const offenders = callsBeforeTheGate(callable.body);
    expect(
      offenders,
      `no ${GATES.join(' or ')} call in this handler at all — a callable with no authorization ` +
        'is a world-writable endpoint, because the Admin SDK bypasses firestore.rules',
    ).toBeDefined();
    expect(
      offenders,
      `these run before the authorization call: ${(offenders ?? []).join(', ')}. Only reading the ` +
        'project id may precede the gate; everything else is work done for a caller who has not ' +
        'been checked yet.',
    ).toEqual([]);
  });

  it('objects to a handler that parses first, so the rule is measuring something', () => {
    // THE SENSITIVITY CONTROL: the exact shape `enqueueMachineTranslation` had until 2026-09-15.
    const broken = `export const c = onCall(OPTS, async (request) => {
      const parsed = parseEnqueuePayload(request.data);
      const db = getFirestore();
      const failure = await authorizeCaller(db, parsed.value.projectId, identityOf(request));
      return { ok: true };
    });`;
    const [callable] = findCallables(broken);
    expect(callable).toBeDefined();
    expect(callsBeforeTheGate(callable!.body)).toEqual(['parseEnqueuePayload']);
  });

  it('does not read a comment as code', () => {
    // The measured false positive of 2026-09-15: `mt/enqueue.ts` explains in a comment why the
    // Firestore handle is resolved inside the handler, and names `initializeApp()` doing so.
    const commented = `export const c = onCall(OPTS, async (request) => {
      // src/index.ts calls initializeApp() after it imports this module.
      /* and parseEnqueuePayload(data) is mentioned here too */
      const db = getFirestore();
      const failure = await authorizeCaller(db, requireProjectId(request.data), callerOf(request));
      return { ok: true };
    });`;
    const [callable] = findCallables(commented);
    expect(callsBeforeTheGate(callable!.body)).toEqual([]);
  });

  it('objects to a handler with no gate at all', () => {
    const ungated = `export const c = onCall(OPTS, async (request) => {
      return await doTheThing(request.data);
    });`;
    const [callable] = findCallables(ungated);
    expect(callsBeforeTheGate(callable!.body)).toBeUndefined();
  });
});

describe('no callable declares an invoker', () => {
  /**
   * The options a callable is declared with, WHEREVER THEY LIVE.
   *
   * THREE OF THE FOUR CALLABLES PASS A NAMED CONST (`onCall(RUNTIME, …)`) and one passes an object
   * literal. The first version of this scanner read only the text between `onCall(` and the arrow,
   * so for the named form it read the identifier `RUNTIME` and nothing else — and the mutation that
   * put `invoker: 'public'` into that const PASSED. A rule that cannot see three quarters of its
   * subject is the shape of thing this file exists to object to, so the identifier is resolved.
   *
   * Scoped to the options rather than the file on purpose: `invoker` is a LEGITIMATE option on an
   * `onRequest`, where firebase-tools' update path does read it (`isHttpsTriggered`). It is only on
   * a callable that it compiles and does nothing.
   */
  function objectAt(source: string, open: number): string {
    let depth = 0;
    for (let i = open; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') {
        depth -= 1;
        if (depth === 0) return source.slice(open, i + 1);
      }
    }
    return source.slice(open);
  }

  function optionsOf(raw: string): string[] {
    const source = stripNonCode(raw);
    const blocks: string[] = [];
    for (const match of source.matchAll(/\bonCall\s*[(<]/g)) {
      const arrow = source.indexOf('=>', match.index);
      if (arrow === -1) continue;
      const head = source.slice(match.index, arrow);
      const brace = head.indexOf('{');
      if (brace !== -1) {
        blocks.push(objectAt(source, match.index + brace));
        continue;
      }
      // A named const: resolve it in the same file, or the rule would read an identifier.
      const named = /onCall\s*\(\s*([A-Za-z_$][\w$]*)\s*,/.exec(head);
      if (named === null) {
        blocks.push(head);
        continue;
      }
      const declaration = new RegExp(
        `\\b(?:const|let|var)\\s+${named[1]!}\\s*(?::[^=]*)?=\\s*\\{`,
      ).exec(source);
      if (declaration === null) {
        blocks.push(head);
        continue;
      }
      blocks.push(objectAt(source, source.indexOf('{', declaration.index)));
    }
    return blocks;
  }

  const OPTIONS = sourceFiles(SRC).flatMap((file) =>
    optionsOf(readFileSync(file, 'utf8')).map(
      (block) => [file.slice(SRC.length + 1), block] as const,
    ),
  );

  it('read one options block per callable, and resolved each to an object', () => {
    expect(OPTIONS).toHaveLength(EXPECTED_CALLABLES);
    // The VALUE, not just the count: an identifier that failed to resolve would still be one
    // "block" per callable while measuring nothing.
    for (const [file, block] of OPTIONS) {
      expect(
        block.trimStart().startsWith('{'),
        `${file}: options did not resolve to an object`,
      ).toBe(true);
      expect(block, `${file}: options resolved to an empty object`).toMatch(/\w+\s*:/);
    }
  });

  it.each(OPTIONS.map(([file, block]) => [file, block]))(
    '%s declares no invoker',
    (_file, block) => {
      // It would type-check (`CallableOptions extends HttpsOptions`), it would never be serialised
      // (firebase-functions emits `callableTrigger: {}`), and the CLI's update path has no callable
      // branch to read it with. Write the binding with gcloud; see DEPLOY.md.
      expect(block).not.toMatch(/\binvoker\s*:/);
    },
  );

  it('catches one added to an inline options object', () => {
    const inline = `export const c = onCall({ region: 'x', invoker: 'public' }, async (r) => {
      return 1;
    });`;
    expect(optionsOf(inline)[0]).toMatch(/\binvoker\s*:/);
  });

  it('catches one added to a named options const, which is the shape that got past it once', () => {
    const named = `const RUNTIME = { region: 'x', memory: '1GiB', invoker: 'public' } as const;
      export const c = onCall(RUNTIME, async (r) => {
        return 1;
      });`;
    expect(optionsOf(named)[0]).toMatch(/\binvoker\s*:/);
  });

  it('does not read the word out of a comment that explains the rule', () => {
    const explained = `const RUNTIME = {
        // invoker: 'public' would compile here and do nothing. See DEPLOY.md.
        region: 'x',
      } as const;
      export const c = onCall(RUNTIME, async (r) => {
        return 1;
      });`;
    expect(optionsOf(explained)[0]).not.toMatch(/\binvoker\s*:/);
  });
});
