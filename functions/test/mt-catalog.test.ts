/**
 * The two pieces of process-wide memory the chain depends on, and the locale
 * matching that decides what an engine is asked in.
 *
 * WHY THESE ARE TESTED APART FROM THE PROVIDERS. Both are about TIME -- a
 * catalogue that must not be fetched twice, a quota that must be forgotten after
 * an hour -- and time is the one thing a provider test cannot assert about
 * without a clock it controls. Every test here injects `now`, so nothing sleeps
 * and nothing is flaky.
 *
 * EVERY "IT DID NOT HAPPEN" ASSERTION HAS A CONTROL. A cache test that counts
 * loads passes for free if the loader is never called at all, which is also what
 * a broken wiring looks like, so the count is asserted to be one rather than
 * asserted not to be two.
 */

import { describe, expect, it } from 'vitest';
import {
  cachedLanguageCatalog,
  matchLocale,
  type LanguageCatalog,
} from '../src/mt/providers/catalog';
import { providerOutage } from '../src/mt/providers/outage';

const CATALOG: LanguageCatalog = { source: ['en', 'de'], target: ['en-GB', 'de', 'tr'] };

/** A clock a test moves by hand. */
function clock(start = 0) {
  let at = start;
  return {
    now: () => at,
    advance(ms: number) {
      at += ms;
    },
  };
}

describe('cachedLanguageCatalog', () => {
  it('reads the catalogue once and serves every later caller from memory', async () => {
    const time = clock();
    let loads = 0;
    const load = cachedLanguageCatalog(
      () => {
        loads += 1;
        return Promise.resolve(CATALOG);
      },
      { now: time.now },
    );

    await expect(load()).resolves.toEqual(CATALOG);
    // ONE, not "fewer than two": a loader that was never called would satisfy
    // any upper bound, and a provider wired to the wrong function looks exactly
    // like that.
    expect(loads).toBe(1);

    time.advance(60_000);
    await expect(load()).resolves.toEqual(CATALOG);
    expect(loads).toBe(1);
  });

  it('shares one in-flight read between callers that arrive together', async () => {
    // The case that matters in a real run: one worker pass asks about 55
    // locales in the same tick. Caching the VALUE would make 55 calls and cache
    // the last one; caching the PROMISE makes one.
    let loads = 0;
    let release: (catalog: LanguageCatalog) => void = () => undefined;
    const load = cachedLanguageCatalog(() => {
      loads += 1;
      return new Promise<LanguageCatalog>((resolve) => {
        release = resolve;
      });
    });

    const waiting = [load(), load(), load()];
    expect(loads).toBe(1);
    release(CATALOG);
    await expect(Promise.all(waiting)).resolves.toEqual([CATALOG, CATALOG, CATALOG]);
  });

  it('re-reads once the success TTL has passed', async () => {
    const time = clock();
    let loads = 0;
    const load = cachedLanguageCatalog(
      () => {
        loads += 1;
        return Promise.resolve(CATALOG);
      },
      { ttlMs: 1000, failureTtlMs: 10, now: time.now },
    );

    await load();
    time.advance(999);
    await load();
    expect(loads).toBe(1);
    time.advance(2);
    await load();
    expect(loads).toBe(2);
  });

  it('does not hold a FAILED read for the success TTL', async () => {
    // The cold-start-with-an-unreachable-endpoint case. A failure cached for
    // twelve hours would switch an engine off for the day; a failure cached for
    // no time at all would re-dial a dead endpoint once per locale. It is held
    // for the short window and no longer.
    const time = clock();
    let loads = 0;
    const load = cachedLanguageCatalog(
      () => {
        loads += 1;
        return Promise.reject(new Error('ENOTFOUND'));
      },
      { ttlMs: 1_000_000, failureTtlMs: 100, now: time.now },
    );

    await expect(load()).rejects.toThrow('ENOTFOUND');
    await expect(load()).rejects.toThrow('ENOTFOUND');
    // Still one: within the failure window the callers share the same rejection
    // rather than each making a call.
    expect(loads).toBe(1);

    time.advance(101);
    await expect(load()).rejects.toThrow('ENOTFOUND');
    expect(loads).toBe(2);
  });

  it('serves the catalogue again after a failure that later succeeds', async () => {
    const time = clock();
    let loads = 0;
    const load = cachedLanguageCatalog(
      () => {
        loads += 1;
        return loads === 1 ? Promise.reject(new Error('down')) : Promise.resolve(CATALOG);
      },
      { ttlMs: 1000, failureTtlMs: 10, now: time.now },
    );

    await expect(load()).rejects.toThrow('down');
    time.advance(11);
    await expect(load()).resolves.toEqual(CATALOG);
    time.advance(11);
    // The success took the LONG ttl, not the short one it was stored with.
    await load();
    expect(loads).toBe(2);
  });
});

describe('matchLocale', () => {
  const codes = ['EN-GB', 'de', 'pt-BR', 'pt-PT', 'zh-Hans'];

  it('matches case-insensitively and hands back the ENGINE’S spelling', () => {
    // The returned string is what gets sent, so it must be the vendor's, not
    // ours: DeepL v2 answers `EN-GB` and Google answers `zh-CN`, and inventing a
    // casing is how a declared-supported locale becomes a 400 per cell.
    expect(matchLocale(codes, 'en-GB')).toBe('EN-GB');
    expect(matchLocale(codes, 'EN-gb')).toBe('EN-GB');
    expect(matchLocale(codes, 'zh-hans')).toBe('zh-Hans');
    expect(matchLocale(codes, 'de')).toBe('de');
  });

  it('narrows a regional locale onto the base language the engine does have', () => {
    expect(matchLocale(codes, 'de-AT')).toBe('de');
    expect(matchLocale(codes, 'de_CH')).toBe('de');
  });

  it('refuses to WIDEN, because picking a variant is a product decision', () => {
    // `pt` must not silently become Brazilian Portuguese. The engine is skipped
    // and the next one in the chain answers, which is a visible outcome; a
    // silently chosen variant is not.
    expect(matchLocale(codes, 'pt')).toBeUndefined();
    expect(matchLocale(codes, 'fr')).toBeUndefined();
    // The control for that pair: the same call shape DOES match when the engine
    // really carries the code, so the two `undefined`s above are a refusal and
    // not a matcher that never matches.
    expect(matchLocale(codes, 'pt-br')).toBe('pt-BR');
  });

  it('matches two spellings of the same language: Bokmål is Google’s `no`', () => {
    const google = ['no', 'iw', 'tl', 'de'];
    expect(matchLocale(google, 'nb')).toBe('no');
    expect(matchLocale(google, 'nb-NO')).toBe('no');
    expect(matchLocale(google, 'he')).toBe('iw');
    expect(matchLocale(google, 'fil')).toBe('tl');
    // An engine that has the code itself is asked in it, not in the alias.
    expect(matchLocale(['nb', 'no'], 'nb')).toBe('nb');
    // Control: Nynorsk is a different written standard and stays unmatched.
    expect(matchLocale(google, 'nn')).toBeUndefined();
  });
});

describe('providerOutage', () => {
  it('remembers a reason and forgets it when the window closes', () => {
    const time = clock();
    const outage = providerOutage({ ttlMs: 1000, now: time.now });

    expect(outage.current()).toBeUndefined();
    outage.declare('quota exhausted');
    expect(outage.current()).toBe('quota exhausted');

    time.advance(999);
    expect(outage.current()).toBe('quota exhausted');
    time.advance(2);
    // Forgotten, so a quota that reset or a role that was granted is picked up
    // without a redeploy.
    expect(outage.current()).toBeUndefined();
  });

  it('extends the window when it is declared again', () => {
    const time = clock();
    const outage = providerOutage({ ttlMs: 1000, now: time.now });
    outage.declare('first');
    time.advance(900);
    outage.declare('second');
    time.advance(900);
    expect(outage.current()).toBe('second');
  });
});
