/**
 * Google Cloud Translation — Advanced (v3), as one implementation of
 * {@link TranslationProvider}.
 *
 * NO API KEY, AND THAT IS NOT A PREFERENCE. Read from Google's own auth page on
 * 2026-09-11: "All methods for the Cloud Translation - Basic API (v2) support API
 * keys", but "The Cloud Translation - Advanced API (v3) does not support API
 * keys." v3 authenticates with Application Default Credentials, which inside a
 * 2nd-gen Cloud Function means the credentials of the service account attached to
 * the function. So this provider has NO secret: there is nothing to put in Secret
 * Manager, nothing to leak, and nothing that can be missing from a deploy. What
 * it needs instead is two things a deploy cannot grant itself, both written into
 * `DEPLOY.md`: the `translate.googleapis.com` API enabled on the project, and
 * `roles/cloudtranslate.user` on the function's runtime service account — the
 * smallest predefined role carrying `cloudtranslate.generalModels.predict`, which
 * is the permission `translateText` documents as its requirement.
 *
 * THE TOKEN COMES FROM firebase-admin, which is already a dependency and is
 * already ADC. Measured rather than assumed: firebase-admin 14.3.0's
 * `ApplicationDefaultCredential` requests
 * `https://www.googleapis.com/auth/cloud-platform` among its scopes
 * (`node_modules/firebase-admin/lib/app/credential-internal.js`, `SCOPES`), and
 * that is one of the two scopes `translateText` and `getSupportedLanguages`
 * accept. Adding `google-auth-library` directly, or `@google-cloud/translate`,
 * would have put a package esbuild must inline into the deployable bundle for a
 * token this process already knows how to mint.
 *
 * WHAT IT REFUSES, AND WHY THE REFUSAL IS THE POINT. `capabilities` says NO to
 * every `plural` key — see `engineKeyTypeCapability` in
 * `packages/shared/src/mt-provider.ts`, which is the one copy of that rule and
 * is read by the panel too — so the chain routes
 * plurals past this engine to one that can write the language. It also says no to
 * a locale Google's own `supportedLanguages` does not list, which is read from
 * the API and cached rather than hardcoded here.
 *
 * THE PLACEHOLDER PROTECTION LAYER IS WIRED IN HERE, and it is `../protect.ts`
 * rather than Google's own no-translate markup. Every string still leaves through
 * exactly one expression and returns through exactly one; what changed is that
 * the outgoing one is now `prepareRequests` and the incoming one `restoreResult`,
 * which are shared with `./deepl.ts` so the two character engines cannot drift
 * into protecting the same damage differently.
 *
 * WHY NOT THE VENDOR HOOK, so nobody "improves" it back. Google can be told to
 * leave a span alone only with `mimeType: 'text/html'` plus
 * `<span translate="no">` or `class="notranslate"` — "You can't selectively
 * ignore segments when you send content as text/plain" — which is why
 * {@link MIME_TYPE} is a named constant rather than a literal. Measured against
 * the live v3 API on 2026-09-11 (`docs/mt-providers.md`), that approach DOES
 * preserve the placeholder in all three locales probed, and it was still
 * rejected: every locale came back with a space inserted before the following
 * punctuation — `<span translate="no">{name}</span> .` — so stripping the markup
 * yields `{name} .` instead of `{name}.` That is a second bug on top of the one
 * being fixed, in every string that ends on a placeholder. The sentinel approach
 * carried eighteen edge cases across tr, ar and ru back byte-identical, so it is
 * the one in use and `text/plain` stays.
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
import { applicationDefault, type Credential } from 'firebase-admin/app';
import { prepareRequests, restoreResult, type PreparedRequest } from '../protect';
import { matchLocale, type CatalogLoader, type LanguageCatalog } from './catalog';
import { arrayField, isHttpStatusError, objectField, requestJson, stringField } from './http';
import type { ProviderOutage } from './outage';

/**
 * `text/plain`, stated because THE DEFAULT IS NOT.
 *
 * From the v3 reference: "The format of the source text, for example,
 * 'text/html', 'text/plain'. If left blank, the MIME type defaults to
 * 'text/html'." Left blank, Google would read `<` and `&` in a source string as
 * markup, and an app string that happens to contain `&` would come back as
 * `&amp;`. It also STAYS text/plain: the protection layer deliberately does not
 * flip this knob — see the header for the measurement that rejected `text/html`.
 */
const MIME_TYPE = 'text/plain';

/**
 * How many strings go in one call.
 *
 * The v3 reference caps `contents` at 1024 entries and recommends "the total
 * content be less than 30,000 codepoints", while the quotas page recommends 5K
 * code points per request. The smaller, recommended figure is used: a run is a
 * background job with a five-minute cadence and no user waiting on one HTTP call,
 * so there is nothing to buy by sitting near a documented ceiling.
 */
const MAX_CONTENTS = 1024;
const MAX_CODEPOINTS = 5_000;

/** What this provider needs from the Cloud Translation API, and nothing else. */
export interface GoogleTranslateClient {
  /** `projects.locations.getSupportedLanguages`, reduced to the two lists that matter. */
  supportedLanguages(): Promise<LanguageCatalog>;
  /**
   * `projects.locations.translateText`. One answer per content, in the same
   * order — the reference is explicit that `translations` "has the same length as
   * `contents`", and this seam keeps that promise or the caller treats the call
   * as failed.
   */
  translateText(input: {
    sourceLanguageCode: string;
    targetLanguageCode: string;
    contents: readonly string[];
  }): Promise<string[]>;
}

/** What one project's Google provider is built from. */
export interface GoogleProviderOptions {
  /** The REST seam. A test supplies a fake; nothing here opens a socket itself. */
  client: GoogleTranslateClient;
  /** The CACHED catalogue read. Never `client.supportedLanguages` directly — see `./catalog.ts`. */
  catalog: CatalogLoader;
  /** The project's source locale; every request in a run shares it. */
  sourceLocale: string;
  /** Where an engine-level refusal is remembered, so the chain can skip it. */
  outage: ProviderOutage;
}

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

/** Codepoints, not UTF-16 units: the quota is documented in code points. */
function codepoints(text: string): number {
  return [...text].length;
}

/**
 * Split one locale's requests into calls that respect both documented limits.
 *
 * SIZED ON THE PROTECTED STRING, not the source: `__TMS_0__` is longer than
 * `{name}`, so measuring the source would under-count what is really sent and
 * could push a call past a limit Google then rejects for every cell in it.
 */
function intoCalls(prepared: readonly PreparedRequest[]): PreparedRequest[][] {
  const calls: PreparedRequest[][] = [];
  let current: PreparedRequest[] = [];
  let size = 0;
  for (const item of prepared) {
    const length = codepoints(item.protectedText.sent);
    // A single string over the limit still goes on its own: splitting a source
    // string would translate half a sentence, and the API's own error is a better
    // answer than a silently mangled one.
    if (current.length > 0 && (current.length >= MAX_CONTENTS || size + length > MAX_CODEPOINTS)) {
      calls.push(current);
      current = [];
      size = 0;
    }
    current.push(item);
    size += length;
  }
  if (current.length > 0) calls.push(current);
  return calls;
}

/**
 * Whether a status means THE ENGINE cannot be used, as opposed to this request
 * being wrong.
 *
 * 401 and 403 only. On this API they mean the token was refused, the
 * `translate.googleapis.com` service is not enabled on the project, or the
 * runtime service account is missing `roles/cloudtranslate.user` — three
 * deployment facts, none of them a property of the cell. Everything else (400 for
 * a request over the size limit, 429, 5xx) is about this call and is classified
 * per cell.
 */
function isEngineLevel(status: number): boolean {
  return status === 401 || status === 403;
}

/** Google's own message for a failed call, wherever it landed. */
function describeGoogleError(body: unknown): string | undefined {
  return stringField(objectField(body, 'error'), 'message') ?? stringField(body, 'message');
}

/** Google Cloud Translation, behind the one-call half of the contract. */
export function googleTranslationProvider(options: GoogleProviderOptions): TranslationProvider {
  return {
    name: 'google',

    /**
     * Three questions, cheapest first, and only the last one can touch the
     * network.
     *
     * The plural refusal is arithmetic and is answered before anything is
     * fetched, which matters: a project translating plurals into 55 locales must
     * not read Google's catalogue 55 times to be told what CLDR already said.
     */
    async capabilities(query: MtCapabilityQuery): Promise<MtCapability> {
      // THE KEY-TYPE HALF IS NOT DECIDED HERE, and that is what keeps the panel
      // and this engine from ever disagreeing: `engineKeyTypeCapability` is the
      // single copy of the rule, and the bulk bar calls the same function to
      // count the cells this chain cannot take before anything is queued.
      const keyType = engineKeyTypeCapability('google', query);
      if (!keyType.can) return keyType;

      const outage = options.outage.current();
      if (outage !== undefined) return cannotTranslate(outage);

      let catalog: LanguageCatalog;
      try {
        catalog = await options.catalog();
      } catch (error) {
        // NOT "supports everything" and NOT "supports nothing" — unknown. The
        // chain skips an engine that cannot say what it does and asks the next
        // one, and `./catalog.ts` remembers the failure for a minute so the next
        // run tries again. A cold instance whose first act is an unreachable
        // endpoint therefore costs a fall-through, not a stalled queue.
        return cannotTranslate(
          `could not read Google's supported languages (is translate.googleapis.com enabled, and does the runtime service account hold roles/cloudtranslate.user?): ${String(error)}`,
        );
      }

      if (matchLocale(catalog.source, query.sourceLocale) === undefined) {
        return cannotTranslate(`Google does not translate from ${query.sourceLocale}`);
      }
      if (matchLocale(catalog.target, query.targetLocale) === undefined) {
        return cannotTranslate(`Google does not translate into ${query.targetLocale}`);
      }
      return CAN_TRANSLATE;
    },

    async translate(requests: readonly TranslationRequest[]): Promise<TranslationResult[]> {
      if (requests.length === 0) return [];
      // Cached, so this is a map lookup on every run after the first; it can
      // still reject, and a rejection here means the whole call failed and every
      // cell in it stays owed, which is exactly the contract's meaning of a throw.
      const catalog = await options.catalog();
      const sourceLanguageCode = matchLocale(catalog.source, options.sourceLocale);
      if (sourceLanguageCode === undefined) {
        // Reaching this is a caller that skipped `capabilities`. Per the
        // contract a throw leaves every cell owed, which is the right outcome for
        // a bug in the worker: nothing is failed for it.
        throw new Error(`google cannot translate from ${options.sourceLocale}`);
      }

      const results: TranslationResult[] = [];
      // Protection refusals are held apart from everything else in `results`
      // because of the engine-level throw below: a cell that was never offered
      // to Google must not count as "something has already come back", or one
      // unprotectable string would stop the whole group re-routing to an engine
      // that could have taken it.
      let refusedCount = 0;
      for (const [targetLocale, group] of byTargetLocale(requests)) {
        const targetLanguageCode = matchLocale(catalog.target, targetLocale);
        if (targetLanguageCode === undefined) {
          throw new Error(`google cannot translate into ${targetLocale}`);
        }

        const { sendable, refused } = prepareRequests('google', group);
        results.push(...refused);
        refusedCount += refused.length;

        for (const batch of intoCalls(sendable)) {
          let texts: string[];
          try {
            texts = await options.client.translateText({
              sourceLanguageCode,
              targetLanguageCode,
              // THE ONE PLACE A STRING LEAVES THIS FILE, and it leaves
              // PROTECTED: every `{name}` has already become `__TMS_0__`. See
              // the header for the measurement that chose sentinels over
              // `text/html` markup.
              contents: batch.map((item) => item.protectedText.sent),
            });
          } catch (error) {
            const status = isHttpStatusError(error) ? error.status : undefined;
            const detail = error instanceof Error ? error.message : String(error);
            if (status !== undefined && isEngineLevel(status)) {
              const reason = `Google Cloud Translation refused this deployment (HTTP ${String(status)}): ${detail}`;
              options.outage.declare(reason);
              // NOTHING PRODUCED YET means the whole call can be thrown away and
              // the chain re-routes this group to the next engine in the same
              // run, with no attempt charged. Once answers exist they have been
              // paid for, so they are kept and the rest are reported retryable —
              // the outage above means the next run skips this engine before it
              // spends anything.
              if (results.length === refusedCount) throw new Error(reason, { cause: error });
              for (const { request } of batch) {
                results.push({ ...refOf(request), error: { message: reason, retryable: true } });
              }
              continue;
            }
            const retryable = status === undefined || status === 429 || status >= 500;
            const message = `google: ${detail}`;
            for (const { request } of batch) {
              results.push({ ...refOf(request), error: { message, retryable } });
            }
            continue;
          }

          if (texts.length !== batch.length) {
            // The reference promises one translation per content. A different
            // count means the mapping by index is not safe, and guessing which
            // answer belongs to which key is how one key gets another's string.
            const message = `google returned ${String(texts.length)} translations for ${String(batch.length)} strings`;
            for (const { request } of batch) {
              results.push({ ...refOf(request), error: { message, retryable: true } });
            }
            continue;
          }

          batch.forEach((item, index) => {
            // THE OTHER END OF THE PROTECTION SEAM. Ordered, not keyed, because
            // ordered is what the API documents; the count check above is what
            // makes relying on it safe. A restoration that cannot be exact comes
            // back as a terminal failure rather than a string — see
            // `restoreResult`.
            results.push(restoreResult('google', item, texts[index] ?? ''));
          });
        }
      }
      return results;
    },
  };
}

/** A request reduced to what identifies its answer. */
function refOf(request: TranslationRequest): { keyName: string; targetLocale: string } {
  return { keyName: request.keyName, targetLocale: request.targetLocale };
}

/* -------------------------------------------------------------------------- */
/* The real client                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The GCP project whose quota and permissions this call runs under.
 *
 * `GCLOUD_PROJECT` is set in every Cloud Functions runtime; `GOOGLE_CLOUD_PROJECT`
 * is the name the same value has elsewhere. Absent — which is the case in a unit
 * test and on a laptop — the provider is reported unavailable by the factory
 * rather than building a client that would call `projects//locations/global`.
 */
export function googleCloudProjectId(): string | undefined {
  const id = process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT;
  return id === undefined || id === '' ? undefined : id;
}

/**
 * ADC, resolved once per instance.
 *
 * `applicationDefault()` builds a `GoogleAuth` that caches and refreshes the
 * token itself, so this is constructed lazily and kept: one per function
 * instance, not one per run, and never at module load, where a missing credential
 * would break an import rather than a call.
 */
let credential: Credential | undefined;

async function accessToken(): Promise<string> {
  credential ??= applicationDefault();
  const token = await credential.getAccessToken();
  return token.access_token;
}

/**
 * The real Cloud Translation client.
 *
 * `translation.googleapis.com` is the host Google's own copy-paste samples use;
 * the REST reference writes `translate.googleapis.com` for the same methods. Both
 * are published, and the samples' host is the one that has been exercised by
 * everyone following the quickstart.
 *
 * `locations/global` because that is what a text translation with no custom model
 * uses, and the reference names it explicitly: "For global calls, use
 * projects/{project-number-or-id}/locations/global".
 */
export function googleTranslateClient(
  projectId: string,
  token: () => Promise<string> = accessToken,
): GoogleTranslateClient {
  const parent = `https://translation.googleapis.com/v3/projects/${projectId}/locations/global`;

  async function headers(): Promise<Record<string, string>> {
    return {
      Authorization: `Bearer ${await token()}`,
      'Content-Type': 'application/json; charset=utf-8',
    };
  }

  return {
    async supportedLanguages() {
      const body = await requestJson(`${parent}/supportedLanguages`, {
        method: 'GET',
        headers: await headers(),
        describeError: describeGoogleError,
      });
      const source: string[] = [];
      const target: string[] = [];
      for (const entry of arrayField(body, 'languages') ?? []) {
        const code = stringField(entry, 'languageCode');
        if (code === undefined) continue;
        // `=== true`, not `!== false`: this is proto3 JSON, where a false
        // boolean is OMITTED from the response. An absent `supportTarget` means
        // no, and reading it as yes would declare support for a direction Google
        // does not have.
        if (objectField(entry, 'supportSource') === true) source.push(code);
        if (objectField(entry, 'supportTarget') === true) target.push(code);
      }
      return { source, target };
    },

    async translateText(input) {
      const body = await requestJson(`${parent}:translateText`, {
        method: 'POST',
        headers: await headers(),
        body: JSON.stringify({
          contents: input.contents,
          mimeType: MIME_TYPE,
          sourceLanguageCode: input.sourceLanguageCode,
          targetLanguageCode: input.targetLanguageCode,
        }),
        describeError: describeGoogleError,
      });
      const translations = arrayField(body, 'translations') ?? [];
      return translations.map((entry) => stringField(entry, 'translatedText') ?? '');
    },
  };
}
