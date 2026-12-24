/**
 * BYO key (option B), the unit half: the source-level secrecy rule, and the provider checks with
 * the network stubbed (no real call is ever made).
 *
 * THE SOURCE RULE. In every file a project's own key passes through, no log call and no error
 * constructor may mention an identifier that holds key material. Read over the code with comments
 * and plain strings blanked by a small tokenizer, so prose cannot trip it — but a template
 * literal's `${...}` interpolations are KEPT, because they are code and are exactly where a key
 * would be spliced into a message (`callable-shape.test.ts`'s `stripNonCode` blanks whole template
 * literals, which the sensitivity control below showed hides `${plaintext}`). The behavioural half —
 * the same rule with a sentinel key through every path — is `__integration__/engine-keys.test.ts`.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { liveEngineKeyVerifier, verdictForStatus } from '../src/engine-keys/verify';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

/** Files the plaintext passes through that log or throw. (`verify.ts` does neither.) */
const FILES = [
  'engine-keys/crypto.ts',
  'engine-keys/store.ts',
  'engine-keys/callables.ts',
  'mt/worker.ts',
  'runs/runs.ts',
];

/**
 * Identifiers that hold a key in those files, used as a VALUE (an object property NAME such as
 * `keys: ids.length` is not a value, hence the lookahead).
 */
const KEY_HOLDERS =
  /\b(key|plaintext|own|keys|apiKey|anthropicApiKey|deeplApiKey|deployment)\b(?!\s*:)/;

/** Comments and string text blanked; template interpolations kept. */
export function codeOnly(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const c = source[i]!;
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i += 1;
    } else if (c === '/' && next === '*') {
      i = source.indexOf('*/', i + 2);
      i = i === -1 ? n : i + 2;
      out += ' ';
    } else if (c === "'" || c === '"') {
      i += 1;
      while (i < n && source[i] !== c) i += source[i] === '\\' ? 2 : 1;
      i += 1;
      out += "''";
    } else if (c === '`') {
      i += 1;
      out += '`';
      while (i < n && source[i] !== '`') {
        if (source[i] === '\\') i += 2;
        else if (source[i] === '$' && source[i + 1] === '{') {
          let depth = 1;
          let j = i + 2;
          while (j < n && depth > 0) {
            if (source[j] === '{') depth += 1;
            else if (source[j] === '}') depth -= 1;
            j += 1;
          }
          out += `\${${source.slice(i + 2, j - 1)}}`;
          i = j;
        } else i += 1;
      }
      i += 1;
      out += '`';
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/** Every `logger.x(...)` and `new XError(...)` call's argument text, braces matched. */
export function sinkCalls(source: string): string[] {
  const code = codeOnly(source);
  const calls: string[] = [];
  for (const match of code.matchAll(/\blogger\.\w+\s*\(|\bnew\s+\w*Error\s*\(/g)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    let depth = 0;
    for (let i = open; i < code.length; i += 1) {
      if (code[i] === '(') depth += 1;
      else if (code[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          calls.push(code.slice(match.index, i + 1));
          break;
        }
      }
    }
  }
  return calls;
}

describe('no log call or error carries key material', () => {
  const calls = FILES.flatMap((file) =>
    sinkCalls(readFileSync(`${SRC}/${file}`, 'utf8')).map((call) => [file, call] as const),
  );

  it('found the sinks, so the rule below is not measuring an empty set', () => {
    // worker.ts and runs.ts log a lot; the engine-key files throw a lot.
    expect(calls.length).toBeGreaterThan(20);
    expect(new Set(calls.map(([file]) => file))).toEqual(new Set(FILES));
  });

  it('the scanner sees a violation when there is one (sensitivity control)', () => {
    const bad = "logger.info('set', { projectId, key });\nthrow new Error(`bad ${plaintext}`);";
    const found = sinkCalls(bad).filter((call) => KEY_HOLDERS.test(call));
    expect(found).toHaveLength(2);
  });

  it.each(calls)('%s: %s', (_file, call) => {
    expect(KEY_HOLDERS.test(call), call).toBe(false);
  });
});

describe('provider checks (network stubbed)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('maps status codes to verdicts', () => {
    expect(verdictForStatus('deepl', 200)).toBe('verified');
    expect(verdictForStatus('deepl', 403)).toBe('rejected');
    expect(verdictForStatus('claude', 401)).toBe('rejected');
    expect(verdictForStatus('deepl', 456)).toBe('verified');
    expect(verdictForStatus('claude', 456)).toBe('unverified');
    expect(verdictForStatus('deepl', 429)).toBe('unverified');
    expect(verdictForStatus('claude', 529)).toBe('unverified');
  });

  it('DeepL: GET /v2/usage on the Free host for a :fx key, with the key in the auth header', async () => {
    const seen: { url: string; method: string | undefined; auth: string | undefined }[] = [];
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      seen.push({
        url,
        method: init?.method,
        auth: (init?.headers as Record<string, string> | undefined)?.Authorization,
      });
      return Promise.resolve(new Response('{"character_count":1}', { status: 200 }));
    });
    expect(await liveEngineKeyVerifier('deepl', 'abc-key:fx')).toBe('verified');
    expect(seen).toEqual([
      {
        url: 'https://api-free.deepl.com/v2/usage',
        method: 'GET',
        auth: 'DeepL-Auth-Key abc-key:fx',
      },
    ]);
  });

  it('DeepL: 403 is rejected, a network failure is unverified', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}', { status: 403 })));
    expect(await liveEngineKeyVerifier('deepl', 'abc-key')).toBe('rejected');
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')));
    expect(await liveEngineKeyVerifier('deepl', 'abc-key')).toBe('unverified');
  });

  it('Claude: GET /v1/models, no tokens; 401 rejected, 200 verified, 500 unverified', async () => {
    const urls: string[] = [];
    let status = 401;
    vi.stubGlobal('fetch', (input: string | URL | Request) => {
      urls.push(input instanceof Request ? input.url : String(input));
      const body =
        status === 200
          ? '{"data":[],"has_more":false,"first_id":null,"last_id":null}'
          : '{"type":"error","error":{"type":"x","message":"x"}}';
      return Promise.resolve(
        new Response(body, { status, headers: { 'content-type': 'application/json' } }),
      );
    });
    expect(await liveEngineKeyVerifier('claude', 'sk-ant-test')).toBe('rejected');
    status = 200;
    expect(await liveEngineKeyVerifier('claude', 'sk-ant-test')).toBe('verified');
    status = 500;
    expect(await liveEngineKeyVerifier('claude', 'sk-ant-test')).toBe('unverified');
    expect(urls.length).toBeGreaterThanOrEqual(3);
    for (const url of urls)
      expect(url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/models\?limit=1$/);
  });
});
