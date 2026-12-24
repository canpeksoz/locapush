/**
 * DeepL, as the free backup in the chain.
 *
 * WHY IT IS IN THE CHAIN AT ALL: DeepL API Free is a monthly character
 * allowance (500,000 characters, per their usage-limits page) on an engine whose
 * output quality is competitive for the European languages it covers. It is the
 * engine that costs nothing when Google is unavailable, and the engine that
 * covers nothing when Arabic plurals are asked for — which is why it sits between
 * Google and Claude and not at either end.
 *
 * THE QUOTA, WHICH IS THE WHOLE REASON THIS FILE HAS AN OUTAGE MEMORY. Read from
 * DeepL's error-handling page on 2026-09-11 rather than recalled, because the
 * code is not one anybody guesses: **HTTP 456** is "Quota exhausted for the
 * billing period or for a Cost Control limit", its retry column says "No.
 * Retrying will not succeed until the quota is raised or the period resets", and
 * the free-tier sentence is explicit — "If you're a Free API user, you'll receive
 * this error when the monthly 500,000 character limit of your subscription has
 * been reached." Their own throttling guidance says to "treat 456 as a stop
 * condition, not a retry condition". So a 456 is not a failed translation: it is
 * an engine that is finished for the month, and the product owner's instruction
 * is to fall through to the next provider rather than fail the item. See
 * `./outage.ts` for how that is expressed without the worker parsing a message.
 *
 * FREE AND PRO ARE DIFFERENT HOSTS, and the key says which: "DeepL API Free
 * authentication keys can be identified easily by the suffix ':fx'", with
 * `api-free.deepl.com` for Free and `api.deepl.com` for Pro. Sending a Free key
 * to the Pro host is a 403, so this is derived from the key rather than
 * configured — one less thing to set and one less thing to set wrongly.
 *
 * WHAT IT REFUSES. Every `plural` key, through the same
 * `engineKeyTypeCapability` switch Google and the panel both read: DeepL's documentation has no ICU, no MessageFormat and no plural
 * support anywhere in it ("Only UTF-8-encoded plain text is supported"), and no
 * amount of markup makes a two-form input produce six forms.
 *
 * THE PLACEHOLDER PROTECTION LAYER IS WIRED IN HERE, through exactly the same
 * two functions Google uses — `prepareRequests` and `restoreResult` in
 * `../protect.ts`. One implementation for both character engines, for the same
 * reason `engineKeyTypeCapability` is one switch: they damage strings the same
 * way and must protect them the same way, and two copies would be two things to
 * keep in step.
 *
 * WHY NOT DeepL'S OWN HOOK, so nobody "improves" it back. `tag_handling: 'xml'`
 * plus `ignore_tags` is what their placeholder guide recommends ("convert
 * markers to XML tags and enable XML handling"), and it is NOT used. Three
 * reasons, in order of weight. It is UNMEASURED: the three approaches in
 * `docs/mt-providers.md` were probed against Google, nobody has a DeepL
 * credential yet, and this repo's rule is that a second engine gets its own
 * table before it is trusted. The equivalent markup approach that WAS measured —
 * Google's `text/html` + `<span translate="no">` — worked and still left an
 * artefact, a space inserted before the following punctuation in all three
 * locales, which is a second bug on top of the one being fixed. And DeepL's own
 * guide warns that a tag carries no meaning for the engine and can cost quality,
 * while a sentinel is an opaque token the engine simply carries. Sentinels also
 * keep this adapter and Google's identical at the one seam where a difference
 * would be invisible until a string shipped wrong.
 */

import {
  CAN_TRANSLATE,
  cannotTranslate,
  engineKeyTypeCapability,
  type MtCapability,
  type MtCapabilityQuery,
  type TranslationProvider,
  type TranslationRequest,
  type TranslationResult,
} from '@locapush/shared';
import { prepareRequests, restoreResult, type PreparedRequest } from '../protect';
import { optionalSecret } from '../secrets';
import { matchLocale, type CatalogLoader, type LanguageCatalog } from './catalog';
import { arrayField, isHttpStatusError, objectField, requestJson, stringField } from './http';
import type { ProviderOutage } from './outage';

/**
 * The DeepL key, as an OPTIONAL Cloud Functions secret.
 *
 * Set with `firebase functions:secrets:set DEEPL_API_KEY`, and then — in the SAME
 * change — added to `SECRETS_WITH_A_VERSION` in `@locapush/shared`, or it is not
 * bound and has no value at runtime. It follows `ANTHROPIC_API_KEY`'s pattern for
 * the reason measured in that file's header: a declared or bound secret WITHOUT a
 * version fails `firebase deploy` for every function in this codebase, so a
 * provider nobody has a key for yet would be unshippable. With no version today,
 * this deploys, and the DeepL provider reports itself unavailable and is skipped
 * by the chain.
 */
export const DEEPL_API_KEY = optionalSecret('DEEPL_API_KEY');

/** "Quota exhausted for the billing period or for a Cost Control limit." Not a retry condition. */
const QUOTA_EXHAUSTED = 456;

/**
 * How many strings go in one call, and how many bytes.
 *
 * "The /v2/translate endpoint accepts up to 50 texts per request and request
 * bodies up to 128 KiB." The byte budget below is deliberately under that: it
 * counts only the source strings, and the JSON around them — field names, quotes,
 * escaped characters — is the headroom.
 */
const MAX_TEXTS = 50;
const MAX_BODY_BYTES = 100_000;

/** What this provider needs from the DeepL API, and nothing else. */
export interface DeeplClient {
  /** `GET /v3/languages?resource=translate_text`, reduced to the two lists that matter. */
  supportedLanguages(): Promise<LanguageCatalog>;
  /**
   * `POST /v2/translate`. "Translations are returned in the same order as they
   * are requested", which is the only thing that makes the index mapping below
   * safe — and the count is checked anyway.
   */
  translate(input: {
    sourceLang: string;
    targetLang: string;
    texts: readonly string[];
  }): Promise<string[]>;
}

/** What one project's DeepL provider is built from. */
export interface DeeplProviderOptions {
  /** The REST seam. A test supplies a fake; nothing here opens a socket itself. */
  client: DeeplClient;
  /** The CACHED catalogue read. Never `client.supportedLanguages` directly — see `./catalog.ts`. */
  catalog: CatalogLoader;
  /** The project's source locale; every request in a run shares it. */
  sourceLocale: string;
  /** Where a 456 is remembered, so the rest of the run skips this engine. */
  outage: ProviderOutage;
}

const encoder = new TextEncoder();

/** The requests of one call, split by the locale they are going to. */
function byTargetLocale(
  requests: readonly TranslationRequest[],
): Map<string, TranslationRequest[]> {
  const groups = new Map<string, TranslationRequest[]>();
  for (const request of requests) {
    const group = groups.get(request.targetLocale) ?? [];
    group.push(request);
    groups.set(request.targetLocale, group);
  }
  return groups;
}

/**
 * Split one locale's requests into calls that respect both documented limits.
 *
 * SIZED ON THE PROTECTED STRING, not the source: `__TMS_0__` is longer than
 * `{name}`, so measuring the source would under-count what is really sent and
 * could push a body past the 128 KiB ceiling this budget exists to stay under.
 */
function intoCalls(prepared: readonly PreparedRequest[]): PreparedRequest[][] {
  const calls: PreparedRequest[][] = [];
  let current: PreparedRequest[] = [];
  let bytes = 0;
  for (const item of prepared) {
    const size = encoder.encode(item.protectedText.sent).length;
    if (current.length > 0 && (current.length >= MAX_TEXTS || bytes + size > MAX_BODY_BYTES)) {
      calls.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += size;
  }
  if (current.length > 0) calls.push(current);
  return calls;
}

/**
 * Whether a status means THE ENGINE is finished, as opposed to this request being
 * wrong.
 *
 * Two, and both come straight off DeepL's error table: 456, the quota, which
 * their docs say will not succeed again until the period resets; and 403,
 * "Authorization failed, or the API key lacks the permission scope for this
 * endpoint", which is a credential problem and not a property of any cell. Every
 * other status is classified per cell below.
 */
function isEngineLevel(status: number): boolean {
  return status === QUOTA_EXHAUSTED || status === 403;
}

/**
 * Retryable, per DeepL's own retry column.
 *
 * Yes for 429 and 529 ("Too many requests in a short period" — "Yes, with
 * exponential backoff") and for 500/503/504 ("Temporary error in DeepL
 * services"). No for 400, 404, 413 and 414: a request that is malformed or too
 * large is the same request next time. A failure with no status at all — a socket
 * that died, a timeout — is retryable, because it says nothing about the request.
 */
function isRetryable(status: number | undefined): boolean {
  if (status === undefined) return true;
  return status === 429 || status === 529 || status >= 500;
}

/** DeepL's own message, from either of the two error shapes its docs describe. */
function describeDeeplError(body: unknown): string | undefined {
  return stringField(body, 'message') ?? stringField(objectField(body, 'error'), 'message');
}

/** A request reduced to what identifies its answer. */
function refOf(request: TranslationRequest): { keyName: string; targetLocale: string } {
  return { keyName: request.keyName, targetLocale: request.targetLocale };
}

/** DeepL, behind the one-call half of the contract. */
export function deeplTranslationProvider(options: DeeplProviderOptions): TranslationProvider {
  return {
    name: 'deepl',

    /** Same three questions as Google's, cheapest first, and for the same reasons. */
    async capabilities(query: MtCapabilityQuery): Promise<MtCapability> {
      // Through `engineKeyTypeCapability`, not `plainTextCapability` directly:
      // see the note in `google.ts`. The mapping from engine to key-type rule is
      // the thing the panel also reads, so it lives in one switch.
      const keyType = engineKeyTypeCapability('deepl', query);
      if (!keyType.can) return keyType;

      // The quota, if a call has already found it gone. This is what makes the
      // fall-through cost ONE 456 per hour rather than one per locale group.
      const outage = options.outage.current();
      if (outage !== undefined) return cannotTranslate(outage);

      let catalog: LanguageCatalog;
      try {
        catalog = await options.catalog();
      } catch (error) {
        return cannotTranslate(`could not read DeepL's supported languages: ${String(error)}`);
      }

      if (matchLocale(catalog.source, query.sourceLocale) === undefined) {
        return cannotTranslate(`DeepL does not translate from ${query.sourceLocale}`);
      }
      if (matchLocale(catalog.target, query.targetLocale) === undefined) {
        // The common one, and it is not an error: DeepL's variants are
        // target-only, so plain `en` is frequently NOT a target even though
        // `en-GB` and `en-US` are. Picking one on the project's behalf is a
        // product decision (see `matchLocale`), so this is a skip and Claude
        // answers it.
        return cannotTranslate(`DeepL does not translate into ${query.targetLocale}`);
      }
      return CAN_TRANSLATE;
    },

    async translate(requests: readonly TranslationRequest[]): Promise<TranslationResult[]> {
      if (requests.length === 0) return [];
      const catalog = await options.catalog();
      const sourceLang = matchLocale(catalog.source, options.sourceLocale);
      if (sourceLang === undefined) {
        throw new Error(`deepl cannot translate from ${options.sourceLocale}`);
      }

      const results: TranslationResult[] = [];
      // Protection refusals are held apart from everything else in `results`
      // because of the engine-level throw below: a cell that was never offered
      // to DeepL must not count as "something has already come back", or one
      // unprotectable string would stop the whole group falling through to an
      // engine that could have taken it — which is the 456 instruction.
      let refusedCount = 0;
      for (const [targetLocale, group] of byTargetLocale(requests)) {
        const targetLang = matchLocale(catalog.target, targetLocale);
        if (targetLang === undefined)
          throw new Error(`deepl cannot translate into ${targetLocale}`);

        const { sendable, refused } = prepareRequests('deepl', group);
        results.push(...refused);
        refusedCount += refused.length;

        for (const batch of intoCalls(sendable)) {
          let texts: string[];
          try {
            texts = await options.client.translate({
              sourceLang,
              targetLang,
              // THE ONE PLACE A STRING LEAVES THIS FILE, and it leaves
              // PROTECTED: every `{name}` has already become `__TMS_0__`. See
              // the header for why this is not `tag_handling: 'xml'`.
              texts: batch.map((item) => item.protectedText.sent),
            });
          } catch (error) {
            const status = isHttpStatusError(error) ? error.status : undefined;
            const detail = error instanceof Error ? error.message : String(error);
            if (status !== undefined && isEngineLevel(status)) {
              const reason =
                status === QUOTA_EXHAUSTED
                  ? `DeepL quota is exhausted for this billing period (HTTP 456): ${detail}`
                  : `DeepL refused this key (HTTP ${String(status)}): ${detail}`;
              options.outage.declare(reason);
              // Nothing produced yet, so the whole call is thrown away and the
              // chain hands this group to the next engine in the SAME run, with
              // no `attempts` charged and no cell failed — which is the
              // instruction: fall through, do not fail the item. Answers already
              // produced have been billed against the quota, so they are kept and
              // the remainder is retryable; the outage means the next run skips
              // this engine before spending anything.
              if (results.length === refusedCount) throw new Error(reason, { cause: error });
              for (const { request } of batch) {
                results.push({ ...refOf(request), error: { message: reason, retryable: true } });
              }
              continue;
            }
            const message = `deepl: ${detail}`;
            for (const { request } of batch) {
              results.push({
                ...refOf(request),
                error: { message, retryable: isRetryable(status) },
              });
            }
            continue;
          }

          if (texts.length !== batch.length) {
            const message = `deepl returned ${String(texts.length)} translations for ${String(batch.length)} texts`;
            for (const { request } of batch) {
              results.push({ ...refOf(request), error: { message, retryable: true } });
            }
            continue;
          }

          batch.forEach((item, index) => {
            // THE OTHER END OF THE PROTECTION SEAM. A restoration that cannot be
            // exact comes back as a terminal failure rather than a string — see
            // `restoreResult`.
            results.push(restoreResult('deepl', item, texts[index] ?? ''));
          });
        }
      }
      return results;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* The real client                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Free or Pro, decided by the key.
 *
 * "DeepL API Free authentication keys can be identified easily by the suffix
 * ':fx'". Deriving it here means a key pasted into Secret Manager is the only
 * thing anyone sets, and there is no second setting that can disagree with it.
 */
export function deeplBaseUrl(apiKey: string): string {
  return apiKey.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
}

/**
 * The real DeepL client.
 *
 * LANGUAGES COME FROM v3, TRANSLATION FROM v2, and that is not an oversight:
 * `GET /v2/languages` is marked **Deprecated** in DeepL's current reference in
 * favour of `GET /v3/languages?resource=translate_text`, while `POST /v2/translate`
 * is the current translate endpoint. v3's codes are BCP 47 (`en-GB`, `pt-BR`,
 * `zh-Hant`) rather than v2's `EN-GB` shouting, which is also the spelling this
 * system's own locales use — and DeepL "accepts language codes case-insensitively
 * as input across all endpoints", so the code that comes out of the catalogue can
 * be sent back verbatim.
 */
export function deeplClient(apiKey: string): DeeplClient {
  const base = deeplBaseUrl(apiKey);
  const headers = {
    Authorization: `DeepL-Auth-Key ${apiKey}`,
    'Content-Type': 'application/json',
  };

  return {
    async supportedLanguages() {
      const body = await requestJson(`${base}/v3/languages?resource=translate_text`, {
        method: 'GET',
        headers,
        describeError: describeDeeplError,
      });
      const source: string[] = [];
      const target: string[] = [];
      // The answer is a bare JSON array, not an object with a field.
      for (const entry of Array.isArray(body) ? body : []) {
        const code = stringField(entry, 'lang');
        if (code === undefined) continue;
        if (objectField(entry, 'usable_as_source') === true) source.push(code);
        if (objectField(entry, 'usable_as_target') === true) target.push(code);
      }
      return { source, target };
    },

    async translate(input) {
      const body = await requestJson(`${base}/v2/translate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          text: input.texts,
          source_lang: input.sourceLang,
          target_lang: input.targetLang,
        }),
        describeError: describeDeeplError,
      });
      const translations = arrayField(body, 'translations') ?? [];
      return translations.map((entry) => stringField(entry, 'text') ?? '');
    },
  };
}
