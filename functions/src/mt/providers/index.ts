/**
 * Name to implementation. The only place in the worker that knows which engines
 * exist.
 *
 * WHAT ADDING A PROVIDER COSTS, exactly, so the claim can be checked rather than
 * believed — and it is the same list it was when there was one engine, which is
 * the property the seam exists to buy:
 *
 * 1. one new file beside `claude.ts` exporting a `TranslationProvider` — for a
 *    REST engine that is `name`, `capabilities` and `translate`, and nothing
 *    else;
 * 2. one member on `MtProvider` in `packages/shared/src/mt-provider.ts`;
 * 3. one `case` in the switch below, plus whatever credential it needs on
 *    {@link MtProviderConfig}, declared with `optionalSecret` and spread into the
 *    scheduled function's `secrets`. Optional is not a kindness: a secret with no
 *    version fails the DEPLOY of every function in the codebase, so a provider
 *    nobody has credentials for yet would otherwise be unshippable.
 *
 * Nothing in `worker.ts`, `enqueue.ts`, `request.ts`, `firestore.rules` or the
 * panel changes. The switch is exhaustive rather than a lookup in a mutable
 * registry: a new member of `MtProvider` that nobody wired up is a compile error
 * here.
 *
 * THE TWO THINGS THAT OUTLIVE A PROVIDER INSTANCE ARE WIRED UP HERE, and only
 * here. A provider is built per project per run, while a language catalogue and
 * an engine-level outage are facts about an ACCOUNT and must survive both — so
 * the process-wide versions (`./catalog.ts`, `./outage.ts`) are attached in this
 * file and nowhere else. Providers take them as options, which is what lets every
 * test supply its own and share nothing with another test.
 */

import {
  unavailableProvider,
  type MtModel,
  type MtProvider,
  type TranslationProvider,
} from '@locapush/shared';
import { anthropicBatchClient } from '../client';
import { sharedLanguageCatalog } from './catalog';
import { claudeTranslationProvider } from './claude';
import { deeplBaseUrl, deeplClient, deeplTranslationProvider } from './deepl';
import { googleTranslateClient, googleTranslationProvider } from './google';
import { sharedProviderOutage } from './outage';

/**
 * Everything any provider might need to be built, for one project, for one run.
 *
 * `model` is Claude's notion of a model and is named `mtModel` on the project
 * document for that reason; a second engine brings its own setting rather than
 * reinterpreting this one. Credentials are passed in rather than read here,
 * because a Cloud Functions secret only has a value inside a function that
 * declared it.
 */
export interface MtProviderConfig {
  sourceLocale: string;
  model: MtModel;
  /**
   * `undefined` when the secret has no version, or has one this deploy does not
   * bind. Every credential on this interface is optional for that reason — see
   * `../secrets.ts` — and a missing one produces an unavailable provider below
   * rather than an exception here.
   */
  anthropicApiKey?: string | undefined;
  /** `DEEPL_API_KEY`. Same rules, same reason. */
  deeplApiKey?: string | undefined;
  /**
   * The GCP project Google Cloud Translation is billed and authorised against.
   *
   * NOT A SECRET — it is `GCLOUD_PROJECT`, which the Cloud Functions runtime sets
   * on every instance, and Google's v3 API takes no API key at all. It is on this
   * interface anyway so that the ambient environment is read in one place
   * (`worker.ts`) rather than inside a provider, which is the same rule every
   * credential here follows.
   */
  googleProjectId?: string | undefined;
}

/**
 * Build one named engine for one project.
 *
 * NEVER THROWS AND NEVER RETURNS `undefined`. A credential that is missing comes
 * back as {@link unavailableProvider}, whose `unavailable` field names what it
 * wants; the chain in `worker.ts` skips such an engine and moves to the next one.
 * A factory that threw would take down a whole scheduled run for a configuration
 * problem that concerns one engine, and one that returned `undefined` would put a
 * null check at every call site.
 */
export function translationProviderFor(
  name: MtProvider,
  config: MtProviderConfig,
): TranslationProvider {
  switch (name) {
    case 'claude': {
      // Emptiness is checked HERE rather than inside the provider: an empty key
      // constructs an `Anthropic` client quite happily and then fails every
      // request with a 401, which the worker would count as three retryable
      // attempts per cell before failing it. Not being configured is not a
      // translation that went wrong.
      const apiKey = config.anthropicApiKey;
      if (apiKey === undefined || apiKey === '') {
        return unavailableProvider('claude', 'ANTHROPIC_API_KEY');
      }
      return claudeTranslationProvider({
        client: anthropicBatchClient(apiKey),
        model: config.model,
        sourceLocale: config.sourceLocale,
      });
    }

    case 'google': {
      const projectId = config.googleProjectId;
      if (projectId === undefined || projectId === '') {
        // There is no secret to be missing: v3 authenticates with Application
        // Default Credentials. What can be absent is the ambient project id,
        // which only happens outside a Cloud Functions runtime — so the sentence
        // says that rather than asking someone to set a secret that does not
        // exist.
        return unavailableProvider(
          'google',
          'GCLOUD_PROJECT',
          'google is not configured: GCLOUD_PROJECT is not set, so there is no GCP project to bill and authorise Cloud Translation against. It needs no API key — see docs/SELF-HOSTING.md, step 6, for the API and the IAM role it does need.',
        );
      }
      const client = googleTranslateClient(projectId);
      return googleTranslationProvider({
        client,
        catalog: sharedLanguageCatalog(`google:${projectId}`, () => client.supportedLanguages()),
        sourceLocale: config.sourceLocale,
        outage: sharedProviderOutage(`google:${projectId}`),
      });
    }

    case 'deepl': {
      const apiKey = config.deeplApiKey;
      if (apiKey === undefined || apiKey === '') {
        return unavailableProvider('deepl', 'DEEPL_API_KEY');
      }
      const client = deeplClient(apiKey);
      // KEYED BY THE HOST, NOT BY THE KEY. The Free and Pro endpoints have
      // different language lists and different quotas, and the host is derived
      // from the key — so this separates the two accounts that can exist without
      // putting a credential in a map key that a heap dump would show.
      const account = deeplBaseUrl(apiKey);
      return deeplTranslationProvider({
        client,
        catalog: sharedLanguageCatalog(account, () => client.supportedLanguages()),
        sourceLocale: config.sourceLocale,
        outage: sharedProviderOutage(account),
      });
    }
  }
}

export { claudeTranslationProvider, type ClaudeProviderOptions } from './claude';
export {
  googleTranslationProvider,
  googleTranslateClient,
  googleCloudProjectId,
  type GoogleProviderOptions,
  type GoogleTranslateClient,
} from './google';
export {
  deeplTranslationProvider,
  deeplClient,
  deeplBaseUrl,
  DEEPL_API_KEY,
  type DeeplProviderOptions,
  type DeeplClient,
} from './deepl';
export {
  cachedLanguageCatalog,
  sharedLanguageCatalog,
  matchLocale,
  type LanguageCatalog,
  type CatalogLoader,
  type CatalogCacheOptions,
} from './catalog';
export {
  providerOutage,
  sharedProviderOutage,
  OUTAGE_TTL_MS,
  type ProviderOutage,
  type ProviderOutageOptions,
} from './outage';
export { HttpStatusError, isHttpStatusError } from './http';
