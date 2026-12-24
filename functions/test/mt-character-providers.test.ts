/**
 * Google and DeepL as implementations of the contract, with no emulator, no
 * socket and no money spent.
 *
 * WHAT IS BEING ARGUED HERE, in order of how much it matters:
 *
 * 1. THE REFUSALS. Both engines must say no to a plural and no to a locale their
 *    own catalogue does not carry, because the chain's whole value is the cells
 *    it does NOT send to the wrong engine. A capability test where everything
 *    says yes proves nothing, so every describe below contains at least one
 *    refusal and at least one acceptance.
 * 2. THE FALL-THROUGH. DeepL's 456 must (a) write nothing, (b) throw so the
 *    worker's chain re-routes the group, and (c) change what `capabilities`
 *    answers so the re-route actually happens. All three are asserted together,
 *    because any two of them without the third is a silent stall.
 * 3. THE WIRE SHAPES, against the responses the vendors document — including the
 *    proto3 rule that a `false` boolean is ABSENT from Google's JSON, which is
 *    the difference between "supports 130 target languages" and "supports all of
 *    them".
 *
 * NOTHING HERE CALLS A REAL API. The fakes stand exactly where the HTTP client
 * stands, and the two suites that do exercise the real clients stub `fetch`
 * itself and assert on what would have been sent.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  placeholdersMatch,
  type TranslationRequest,
  type TranslationResult,
} from '@locapush/shared';
import { cachedLanguageCatalog, type LanguageCatalog } from '../src/mt/providers/catalog';
import {
  deeplBaseUrl,
  deeplClient,
  deeplTranslationProvider,
  type DeeplClient,
} from '../src/mt/providers/deepl';
import {
  googleTranslateClient,
  googleTranslationProvider,
  type GoogleTranslateClient,
} from '../src/mt/providers/google';
import { HttpStatusError, isHttpStatusError } from '../src/mt/providers/http';
import { providerOutage } from '../src/mt/providers/outage';

/** English in, three locales out. `pt` is deliberately absent so a refusal has a subject. */
const CATALOG: LanguageCatalog = {
  source: ['en', 'de'],
  target: ['de', 'tr', 'ar'],
};

function request(overrides: Partial<TranslationRequest> = {}): TranslationRequest {
  return {
    keyName: 'app.home.title',
    targetLocale: 'de',
    sourceText: 'Welcome back, {name}',
    type: 'text',
    placeholders: ['name'],
    pluralCategories: [],
    description: 'Headline on the home screen',
    ...overrides,
  };
}

/** A catalogue loader that counts how often it was actually consulted. */
function countingCatalog(catalog: LanguageCatalog | Error) {
  let reads = 0;
  const load = () => {
    reads += 1;
    return catalog instanceof Error ? Promise.reject(catalog) : Promise.resolve(catalog);
  };
  return { load, reads: () => reads };
}

class FakeGoogle implements GoogleTranslateClient {
  readonly calls: { sourceLanguageCode: string; targetLanguageCode: string; contents: string[] }[] =
    [];
  answer: (contents: readonly string[]) => Promise<string[]> = (contents) =>
    Promise.resolve(contents.map((text) => `de:${text}`));

  supportedLanguages(): Promise<LanguageCatalog> {
    // A CONTROL, not a stub. The provider must read the CACHED loader; a
    // provider that called the client directly would refetch the catalogue once
    // per cell in production, and nothing else in this suite would notice.
    return Promise.reject(new Error('the provider must use the cached catalogue loader'));
  }

  translateText(input: {
    sourceLanguageCode: string;
    targetLanguageCode: string;
    contents: readonly string[];
  }): Promise<string[]> {
    this.calls.push({ ...input, contents: [...input.contents] });
    return this.answer(input.contents);
  }
}

class FakeDeepl implements DeeplClient {
  readonly calls: { sourceLang: string; targetLang: string; texts: string[] }[] = [];
  answer: (texts: readonly string[]) => Promise<string[]> = (texts) =>
    Promise.resolve(texts.map((text) => `de:${text}`));

  supportedLanguages(): Promise<LanguageCatalog> {
    return Promise.reject(new Error('the provider must use the cached catalogue loader'));
  }

  translate(input: {
    sourceLang: string;
    targetLang: string;
    texts: readonly string[];
  }): Promise<string[]> {
    this.calls.push({ ...input, texts: [...input.texts] });
    return this.answer(input.texts);
  }
}

function googleWith(
  client: GoogleTranslateClient,
  catalog: () => Promise<LanguageCatalog>,
  outage = providerOutage(),
) {
  return googleTranslationProvider({ client, catalog, sourceLocale: 'en', outage });
}

function deeplWith(
  client: DeeplClient,
  catalog: () => Promise<LanguageCatalog>,
  outage = providerOutage(),
) {
  return deeplTranslationProvider({ client, catalog, sourceLocale: 'en', outage });
}

const okCatalog = () => Promise.resolve(CATALOG);

/* -------------------------------------------------------------------------- */
/* What they refuse                                                            */
/* -------------------------------------------------------------------------- */

describe.each(['google', 'deepl'] as const)('%s capabilities', (name) => {
  const build = (catalog: () => Promise<LanguageCatalog>, outage = providerOutage()) =>
    name === 'google'
      ? googleWith(new FakeGoogle(), catalog, outage)
      : deeplWith(new FakeDeepl(), catalog, outage);

  it('says yes to a text key going to a locale the catalogue lists', async () => {
    const verdict = await build(okCatalog).capabilities({
      sourceLocale: 'en',
      targetLocale: 'de',
      type: 'text',
    });
    expect(verdict.can).toBe(true);
  });

  it('refuses a plural WITHOUT reading the catalogue at all', async () => {
    // Not a micro-optimisation: `capabilities` is asked once per locale per
    // project per run, and a plural-heavy project would otherwise make a
    // list-languages call to be told what CLDR already knew.
    const catalog = countingCatalog(CATALOG);
    const verdict = await build(catalog.load).capabilities({
      sourceLocale: 'en',
      targetLocale: 'ar',
      type: 'plural',
    });
    expect(verdict.can).toBe(false);
    expect(verdict.reason).toContain('cannot invent');
    expect(catalog.reads()).toBe(0);
  });

  it('refuses a locale its catalogue does not carry, and names it', async () => {
    const verdict = await build(okCatalog).capabilities({
      sourceLocale: 'en',
      targetLocale: 'pt',
      type: 'text',
    });
    expect(verdict.can).toBe(false);
    expect(verdict.reason).toContain('pt');
  });

  it('refuses a SOURCE locale its catalogue does not carry', async () => {
    const verdict = await build(okCatalog).capabilities({
      sourceLocale: 'is',
      targetLocale: 'de',
      type: 'text',
    });
    expect(verdict.can).toBe(false);
    expect(verdict.reason).toContain('is');
  });

  it('refuses when the catalogue cannot be read, rather than assuming either way', async () => {
    const verdict = await build(() => Promise.reject(new Error('ENOTFOUND'))).capabilities({
      sourceLocale: 'en',
      targetLocale: 'de',
      type: 'text',
    });
    expect(verdict.can).toBe(false);
    expect(verdict.reason).toContain('ENOTFOUND');
  });

  it('refuses while an outage stands, and accepts again once it lapses', async () => {
    let at = 0;
    const outage = providerOutage({ ttlMs: 100, now: () => at });
    const provider = build(okCatalog, outage);
    const query = { sourceLocale: 'en', targetLocale: 'de', type: 'text' } as const;

    outage.declare('quota is gone');
    expect((await provider.capabilities(query)).reason).toBe('quota is gone');
    at = 101;
    // The control: the same provider, same query, says yes once the window has
    // closed -- so the refusal above was the outage and not something permanent.
    expect((await provider.capabilities(query)).can).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Google, translating                                                         */
/* -------------------------------------------------------------------------- */

describe('googleTranslationProvider.translate', () => {
  it('sends the catalogue’s own code, not the locale it was asked about', async () => {
    // `de-AT` is not in the catalogue; `de` is. Sending `de-AT` would be a 400
    // for every cell in the group, and sending nothing would be worse.
    const client = new FakeGoogle();
    const catalog: LanguageCatalog = { source: ['EN'], target: ['de'] };
    const provider = googleTranslationProvider({
      client,
      catalog: () => Promise.resolve(catalog),
      sourceLocale: 'en-US',
      outage: providerOutage(),
    });

    await provider.translate([request({ targetLocale: 'de-AT' })]);
    expect(client.calls[0]?.sourceLanguageCode).toBe('EN');
    expect(client.calls[0]?.targetLanguageCode).toBe('de');
  });

  it('answers every request, matched by position within a call it controls', async () => {
    const client = new FakeGoogle();
    const provider = googleWith(client, okCatalog);
    const results = await provider.translate([
      request({ keyName: 'a', sourceText: 'one' }),
      request({ keyName: 'b', sourceText: 'two' }),
    ]);

    expect(client.calls).toHaveLength(1);
    expect(results).toEqual([
      { keyName: 'a', targetLocale: 'de', text: 'de:one' },
      { keyName: 'b', targetLocale: 'de', text: 'de:two' },
    ]);
  });

  it('opens one call per target locale', async () => {
    const client = new FakeGoogle();
    const results = await googleWith(client, okCatalog).translate([
      request({ keyName: 'a', targetLocale: 'de' }),
      request({ keyName: 'b', targetLocale: 'tr' }),
    ]);
    expect(client.calls.map((call) => call.targetLanguageCode).sort()).toEqual(['de', 'tr']);
    expect(results).toHaveLength(2);
  });

  it('splits a group that exceeds the documented request size', async () => {
    // 5,000 code points is Google's own recommendation; two 3,000-character
    // strings cannot share a call.
    const client = new FakeGoogle();
    const long = 'x'.repeat(3_000);
    await googleWith(client, okCatalog).translate([
      request({ keyName: 'a', sourceText: long }),
      request({ keyName: 'b', sourceText: long }),
    ]);
    expect(client.calls).toHaveLength(2);
    // The control: two SHORT strings do share one, so the split above is the
    // size rule and not one-call-per-string.
    const second = new FakeGoogle();
    await googleWith(second, okCatalog).translate([
      request({ keyName: 'a', sourceText: 'short' }),
      request({ keyName: 'b', sourceText: 'short' }),
    ]);
    expect(second.calls).toHaveLength(1);
  });

  it('STILL does not validate — an answer that invented a placeholder is an ordinary success', async () => {
    // THE LOAD-BEARING ONE, and it survived the protection layer. Protection
    // guarantees what was SENT comes back; it does not judge the answer. Here
    // every sentinel is intact and the engine has added `{extra}` of its own,
    // which `placeholdersMatch` in the worker rejects and this provider must
    // not. A provider that validated its own output is the thing the contract
    // forbids — see `docs/mt-providers.md`, "rejected by validation, not special
    // cased".
    const client = new FakeGoogle();
    client.answer = (contents) => Promise.resolve(contents.map((text) => `${text} und {extra}`));
    const [result] = await googleWith(client, okCatalog).translate([request()]);
    expect(result?.text).toBe('Welcome back, {name} und {extra}');
    expect(result?.error).toBeUndefined();
    // The control: the worker's gate is still the thing that stops it.
    expect(placeholdersMatch('Welcome back, {name}', result?.text ?? '')).toBe(false);
  });

  it('treats a mismatched answer count as retryable rather than guessing the mapping', async () => {
    const client = new FakeGoogle();
    client.answer = () => Promise.resolve(['only one']);
    const results = await googleWith(client, okCatalog).translate([
      request({ keyName: 'a' }),
      request({ keyName: 'b' }),
    ]);
    expect(results).toHaveLength(2);
    for (const result of results) {
      expect(result.error?.retryable).toBe(true);
      expect(result.error?.message).toContain('1 translations for 2');
    }
  });

  it('declares an outage and throws when the deployment itself is refused', async () => {
    // 403 is "the API is not enabled" or "the service account has no
    // cloudtranslate role". Nothing about the cells is wrong, so nothing is
    // written and the chain re-routes the whole group in the same run.
    const client = new FakeGoogle();
    client.answer = () => Promise.reject(new HttpStatusError(403, 'PERMISSION_DENIED'));
    const outage = providerOutage();
    const provider = googleWith(client, okCatalog, outage);

    await expect(provider.translate([request()])).rejects.toThrow('403');
    expect(outage.current()).toContain('403');
    // And the engine now says so, which is what makes the worker's re-route
    // happen rather than merely being possible.
    const verdict = await provider.capabilities({
      sourceLocale: 'en',
      targetLocale: 'de',
      type: 'text',
    });
    expect(verdict.can).toBe(false);
  });

  it('keeps translations already paid for when the refusal arrives mid-way', async () => {
    // Throwing here would discard a call that has already been billed. The
    // outage is still declared, so the next run skips this engine before
    // spending anything.
    const client = new FakeGoogle();
    let call = 0;
    client.answer = (contents) => {
      call += 1;
      return call === 1
        ? Promise.resolve(contents.map((text) => `de:${text}`))
        : Promise.reject(new HttpStatusError(403, 'PERMISSION_DENIED'));
    };
    const outage = providerOutage();
    const long = 'x'.repeat(3_000);
    const results = await googleWith(client, okCatalog, outage).translate([
      request({ keyName: 'a', sourceText: long }),
      request({ keyName: 'b', sourceText: long }),
    ]);

    expect(results[0]?.text).toBe(`de:${long}`);
    expect(results[1]?.error?.retryable).toBe(true);
    expect(outage.current()).toContain('403');
  });

  it.each([
    [429, true],
    [503, true],
    [400, false],
  ])('classifies a %s as retryable=%s, per cell', async (status, retryable) => {
    const client = new FakeGoogle();
    client.answer = () => Promise.reject(new HttpStatusError(status, 'nope'));
    const results = await googleWith(client, okCatalog).translate([request()]);
    expect(results[0]?.error?.retryable).toBe(retryable);
  });
});

/* -------------------------------------------------------------------------- */
/* DeepL, translating                                                          */
/* -------------------------------------------------------------------------- */

describe('deeplTranslationProvider.translate', () => {
  it('answers every request, and sends the catalogue’s codes', async () => {
    const client = new FakeDeepl();
    const results = await deeplWith(client, okCatalog).translate([
      request({ keyName: 'a', sourceText: 'one' }),
      request({ keyName: 'b', sourceText: 'two' }),
    ]);
    expect(client.calls[0]?.sourceLang).toBe('en');
    expect(client.calls[0]?.targetLang).toBe('de');
    expect(results.map((result) => result.text)).toEqual(['de:one', 'de:two']);
  });

  it('splits at the documented 50 texts per request', async () => {
    const client = new FakeDeepl();
    const many = Array.from({ length: 51 }, (_unused, index) =>
      request({ keyName: `key.${String(index)}`, sourceText: 'x' }),
    );
    const results = await deeplWith(client, okCatalog).translate(many);
    expect(client.calls.map((call) => call.texts.length)).toEqual([50, 1]);
    expect(results).toHaveLength(51);
  });

  it('falls through on a 456: nothing produced, an outage declared, and capabilities flipped', async () => {
    // THE ONE THE PRODUCT OWNER ASKED FOR, and all three halves of it. 456 is
    // "Quota exhausted for the billing period", which DeepL's own docs call a
    // stop condition rather than a retry condition. The cells must not be
    // failed; the call must throw so the worker writes nothing and charges no
    // attempt; and the engine must now say it cannot serve, which is what makes
    // the worker hand the identical group to the next provider in the chain.
    const client = new FakeDeepl();
    client.answer = () =>
      Promise.reject(
        new HttpStatusError(456, 'Quota exceeded. The character limit has been reached.'),
      );
    const outage = providerOutage();
    const provider = deeplWith(client, okCatalog, outage);
    const query = { sourceLocale: 'en', targetLocale: 'de', type: 'text' } as const;

    // Before: it would have taken the work.
    expect((await provider.capabilities(query)).can).toBe(true);

    await expect(provider.translate([request()])).rejects.toThrow('456');

    expect(outage.current()).toContain('quota');
    const after = await provider.capabilities(query);
    expect(after.can).toBe(false);
    expect(after.reason).toContain('456');
  });

  it('treats a refused key the same way — engine-level, not cell-level', async () => {
    const client = new FakeDeepl();
    client.answer = () => Promise.reject(new HttpStatusError(403, 'Authorization failed'));
    const outage = providerOutage();
    await expect(deeplWith(client, okCatalog, outage).translate([request()])).rejects.toThrow(
      '403',
    );
    expect(outage.current()).toContain('403');
  });

  it.each([
    [429, true],
    [529, true],
    [500, true],
    [400, false],
    [413, false],
    [404, false],
  ])('classifies a %s as retryable=%s, per cell', async (status, retryable) => {
    const client = new FakeDeepl();
    client.answer = () => Promise.reject(new HttpStatusError(status, 'nope'));
    const results: TranslationResult[] = await deeplWith(client, okCatalog).translate([request()]);
    expect(results[0]?.error?.retryable).toBe(retryable);
    // And no outage: a rate limit is not an engine that is finished, so the
    // chain must NOT re-route on it.
    expect(results[0]?.error?.message).toContain('deepl');
  });

  it('does not declare an outage for an ordinary failure', async () => {
    const client = new FakeDeepl();
    client.answer = () => Promise.reject(new HttpStatusError(429, 'slow down'));
    const outage = providerOutage();
    await deeplWith(client, okCatalog, outage).translate([request()]);
    // The control for every `outage.current()).toContain(...)` above: the memory
    // stays empty unless something engine-level happened.
    expect(outage.current()).toBeUndefined();
  });
});

describe('deeplBaseUrl', () => {
  it('reads Free versus Pro off the key’s own suffix', () => {
    // "DeepL API Free authentication keys can be identified easily by the suffix
    // ':fx'", and sending a Free key to the Pro host is a 403.
    expect(deeplBaseUrl('279a2e9d-83b3-c416-7e2d-f721593e42a0:fx')).toBe(
      'https://api-free.deepl.com',
    );
    expect(deeplBaseUrl('279a2e9d-83b3-c416-7e2d-f721593e42a0')).toBe('https://api.deepl.com');
  });
});

/* -------------------------------------------------------------------------- */
/* The real clients, against the documented wire shapes                        */
/* -------------------------------------------------------------------------- */

/** One stubbed HTTP exchange, recording what was sent. */
function stubFetch(reply: { status: number; body: unknown }) {
  const sent: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
  return sent;
}

describe('the real Google client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads a language as a TARGET only when the API says so explicitly', async () => {
    // PROTO3 JSON OMITS A FALSE BOOLEAN. `zz` below carries neither flag, which
    // in Google's encoding means "neither source nor target" -- and reading an
    // absent field as anything but false would declare support for every
    // language in the list.
    stubFetch({
      status: 200,
      body: {
        languages: [
          { languageCode: 'de', supportSource: true, supportTarget: true },
          { languageCode: 'en', supportSource: true },
          { languageCode: 'zz' },
        ],
      },
    });
    const catalog = await googleTranslateClient('p', () =>
      Promise.resolve('token'),
    ).supportedLanguages();
    expect(catalog.source).toEqual(['de', 'en']);
    expect(catalog.target).toEqual(['de']);
  });

  it('sends text/plain and a bearer token, and reads translatedText back', async () => {
    const sent = stubFetch({
      status: 200,
      body: { translations: [{ translatedText: 'Hallo' }, { translatedText: 'Welt' }] },
    });
    const texts = await googleTranslateClient('__FIREBASE_PROJECT_ID__', () =>
      Promise.resolve('tok'),
    ).translateText({
      sourceLanguageCode: 'en',
      targetLanguageCode: 'de',
      contents: ['Hello', 'World'],
    });

    expect(texts).toEqual(['Hallo', 'Welt']);
    const call = sent[0];
    expect(call?.url).toBe(
      'https://translation.googleapis.com/v3/projects/__FIREBASE_PROJECT_ID__/locations/global:translateText',
    );
    expect((call?.init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    // `text/plain` STATED. The documented default is text/html, under which an
    // app string containing `&` comes back as `&amp;`.
    const body = JSON.parse(typeof call?.init.body === 'string' ? call.init.body : '{}') as Record<
      string,
      unknown
    >;
    expect(body.mimeType).toBe('text/plain');
  });

  it('turns a refusal into an HttpStatusError carrying the status', async () => {
    stubFetch({
      status: 403,
      body: { error: { code: 403, message: 'Cloud Translation API has not been used' } },
    });
    const error: unknown = await googleTranslateClient('p', () => Promise.resolve('tok'))
      .supportedLanguages()
      .catch((thrown: unknown) => thrown);
    // Through the shipped type guard, which is what the providers classify on:
    // a `toMatchObject` here would pass against a plain Error carrying a
    // `status` property that no `isHttpStatusError` would ever narrow.
    expect(isHttpStatusError(error)).toBe(true);
    expect(isHttpStatusError(error) ? error.status : undefined).toBe(403);
    expect(String(error)).toContain('has not been used');
  });
});

describe('the real DeepL client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the v3 language list, which is the endpoint that is not deprecated', async () => {
    const sent = stubFetch({
      status: 200,
      body: [
        { lang: 'de', usable_as_source: true, usable_as_target: true },
        { lang: 'en', usable_as_source: true },
        { lang: 'en-GB', usable_as_target: true },
      ],
    });
    const catalog = await deeplClient('key:fx').supportedLanguages();

    expect(sent[0]?.url).toBe('https://api-free.deepl.com/v3/languages?resource=translate_text');
    expect(catalog.source).toEqual(['de', 'en']);
    // `en` is a source and NOT a target, which is DeepL's documented shape --
    // its variants are target-only. The chain skips English and Claude takes it.
    expect(catalog.target).toEqual(['de', 'en-GB']);
  });

  it('authenticates with DeepL-Auth-Key and reads translations[].text', async () => {
    const sent = stubFetch({ status: 200, body: { translations: [{ text: 'Hallo' }] } });
    const texts = await deeplClient('key:fx').translate({
      sourceLang: 'en',
      targetLang: 'de',
      texts: ['Hello'],
    });

    expect(texts).toEqual(['Hallo']);
    expect(sent[0]?.url).toBe('https://api-free.deepl.com/v2/translate');
    expect((sent[0]?.init.headers as Record<string, string>).Authorization).toBe(
      'DeepL-Auth-Key key:fx',
    );
  });

  it('surfaces 456 as a status, not as a parse error', async () => {
    // The status is the only thing that distinguishes "the month is over" from
    // "this string was rejected", so it has to survive the trip.
    stubFetch({ status: 456, body: { message: 'Quota exceeded.' } });
    const error: unknown = await deeplClient('key:fx')
      .translate({ sourceLang: 'en', targetLang: 'de', texts: ['Hello'] })
      .catch((thrown: unknown) => thrown);
    expect(isHttpStatusError(error) ? error.status : undefined).toBe(456);
    expect(String(error)).toContain('Quota exceeded');
  });
});

describe('the catalogue the factory wires up', () => {
  it('is the cached loader, so a provider never re-reads it per cell', async () => {
    // Proved by construction here rather than by inspection of `index.ts`: the
    // provider is handed a cached loader, and two capability questions produce
    // one read.
    const catalog = countingCatalog(CATALOG);
    const provider = googleWith(new FakeGoogle(), cachedLanguageCatalog(catalog.load));
    await provider.capabilities({ sourceLocale: 'en', targetLocale: 'de', type: 'text' });
    await provider.capabilities({ sourceLocale: 'en', targetLocale: 'tr', type: 'text' });
    expect(catalog.reads()).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/* The protection layer, where the two engines meet it                         */
/* -------------------------------------------------------------------------- */

/**
 * ONE SUITE FOR BOTH ENGINES, deliberately. Google and DeepL damage strings the
 * same way and share one protect/restore implementation (`src/mt/protect.ts`),
 * so a test that only covered Google would let the DeepL adapter be wired up
 * wrongly — sending `request.sourceText` instead of the protected string — and
 * nothing would catch it until a DeepL credential arrived and shipped `{isim}`
 * to a user.
 *
 * The pure behaviour of protect/restore is argued in `mt-protect.test.ts`. What
 * is argued HERE is only the wiring: that the protected string is what actually
 * reaches the client, that the answer is put back before the result leaves, and
 * that a cell which cannot be protected costs no API call.
 */
describe.each(['google', 'deepl'] as const)('%s, protecting what it sends', (name) => {
  interface Harness {
    /** What the client was handed, per call. */
    sent: () => string[][];
    /** Make the engine answer with this, given what it was sent. */
    answerWith: (answer: (sent: readonly string[]) => Promise<string[]>) => void;
    translate: (requests: TranslationRequest[]) => Promise<TranslationResult[]>;
  }

  function harness(outage = providerOutage()): Harness {
    if (name === 'google') {
      const client = new FakeGoogle();
      const provider = googleWith(client, okCatalog, outage);
      return {
        sent: () => client.calls.map((call) => call.contents),
        answerWith: (answer) => {
          client.answer = answer;
        },
        translate: (requests) => provider.translate(requests),
      };
    }
    const client = new FakeDeepl();
    const provider = deeplWith(client, okCatalog, outage);
    return {
      sent: () => client.calls.map((call) => call.texts),
      answerWith: (answer) => {
        client.answer = answer;
      },
      translate: (requests) => provider.translate(requests),
    };
  }

  it('sends the sentinel, not the placeholder', () => {
    // THE WIRING ASSERTION. `{name}` reached Google raw on 2026-09-11 and came
    // back from Turkish as `{isim}` — a placeholder the SDK can never fill,
    // inside a sentence that reads perfectly. This is the line that stops it.
    const engine = harness();
    return engine.translate([request({ sourceText: 'Good morning, {name}' })]).then(() => {
      expect(engine.sent()[0]).toEqual(['Good morning, __TMS_0__']);
    });
  });

  it('puts the placeholder back, wherever the target grammar moved it', async () => {
    const engine = harness();
    engine.answerWith((sent) =>
      // Turkish word order, which is what the live probe actually returned: the
      // sentinel moves and the sentence is rebuilt around it.
      Promise.resolve(
        sent.map((text) => text.replace('Good morning, __TMS_0__', '__TMS_0__, günaydın')),
      ),
    );
    const [result] = await engine.translate([request({ sourceText: 'Good morning, {name}' })]);
    expect(result?.text).toBe('{name}, günaydın');
    expect(result?.error).toBeUndefined();
  });

  it('fails the cell terminally when a sentinel does not come back', async () => {
    // Not a string, and not retryable: a character engine's answer to the
    // identical protected string is the identical answer. The alternative is
    // restoring by guesswork or shipping a literal `__TMS_0__`, and both are
    // worse than a cell a human is told about.
    const engine = harness();
    engine.answerWith(() => Promise.resolve(['Guten Morgen']));
    const [result] = await engine.translate([request({ sourceText: 'Good morning, {name}' })]);
    expect(result?.text).toBeUndefined();
    expect(result?.error?.retryable).toBe(false);
    expect(result?.error?.message).toContain('__TMS_0__');
  });

  it('refuses an unprotectable string without spending a call on it', async () => {
    const engine = harness();
    const [result] = await engine.translate([
      request({ sourceText: 'You have {count, plural, one{a} other{b}} left' }),
    ]);
    expect(result?.error?.retryable).toBe(false);
    expect(result?.error?.message).toContain('ICU structure');
    // The half that matters for the bill and for the retry budget: the engine
    // was never called at all.
    expect(engine.sent()).toEqual([]);
  });

  it('still translates the rest of a group that contains one unprotectable string', async () => {
    // The control for the refusal above: one bad cell must not take its
    // neighbours down, and the call that goes out must carry only the cell it
    // can serve.
    const engine = harness();
    const results = await engine.translate([
      request({ keyName: 'icu', sourceText: '{count, plural, one{a} other{b}}' }),
      request({ keyName: 'fine', sourceText: 'Good morning, {name}' }),
    ]);
    expect(engine.sent()).toEqual([['Good morning, __TMS_0__']]);
    expect(results.find((result) => result.keyName === 'icu')?.error?.retryable).toBe(false);
    expect(results.find((result) => result.keyName === 'fine')?.text).toBe(
      'de:Good morning, {name}',
    );
  });

  it('measures a call’s size on the PROTECTED string, not the source', async () => {
    // `__TMS_0__` is six code points longer than `{a}`. Two strings that fit the
    // documented budget as sources do not fit it once protected, and a splitter
    // that measured the source would build a call bigger than the engine was
    // told to expect — rejected for every cell in it, not just the one that
    // pushed it over.
    const engine = harness();
    const filler = 'x'.repeat(name === 'google' ? 2_497 : 49_997);
    await engine.translate([
      request({ keyName: 'a', sourceText: `${filler}{a}` }),
      request({ keyName: 'b', sourceText: `${filler}{a}` }),
    ]);
    expect(engine.sent()).toHaveLength(2);

    // THE CONTROL, and it is what makes this test about the sentinel rather than
    // about the budget: the identical pair WITHOUT placeholders is one call, so
    // the split above was the six characters protection added.
    const unprotected = harness();
    await unprotected.translate([
      request({ keyName: 'a', sourceText: `${filler}yyy` }),
      request({ keyName: 'b', sourceText: `${filler}yyy` }),
    ]);
    expect(unprotected.sent()).toHaveLength(1);
  });

  it('still throws on an engine-level refusal when the only other result is a protection refusal', async () => {
    // A cell that was never offered to the engine must not count as "something
    // has already come back". If it did, one unprotectable string anywhere in a
    // group would turn the engine-level failure into per-cell errors and the
    // chain would never re-route the group to a provider that could serve it —
    // the exact silent stall `docs/mt-providers.md` calls the fourth way to be
    // skipped.
    const outage = providerOutage();
    const engine = harness(outage);
    engine.answerWith(() =>
      Promise.reject(new HttpStatusError(name === 'google' ? 403 : 456, 'refused')),
    );
    await expect(
      engine.translate([
        request({ keyName: 'icu', sourceText: '{count, plural, one{a} other{b}}' }),
        request({ keyName: 'fine' }),
      ]),
    ).rejects.toThrow(name === 'google' ? '403' : '456');
    expect(outage.current()).toBeDefined();
  });
});
