/**
 * M3's machine-translation lane, in one module.
 *
 * `src/index.ts` is the deploy manifest and is owned elsewhere; it should
 * re-export exactly two things from here, and nothing else in this directory is
 * a deployable function:
 *
 * ```ts
 * export { enqueueMachineTranslationCallable as enqueueMachineTranslation } from './mt';
 * export { mtWorkerScheduled as mtWorker } from './mt';
 * ```
 *
 * The names on the right are what the deployed functions are called, and the
 * panel calls `httpsCallable(functions, 'enqueueMachineTranslation')`. Region
 * and instance caps come from the codebase-wide `setGlobalOptions` in
 * `src/index.ts`; neither function overrides them.
 */

export {
  enqueueMachineTranslationCallable,
  enqueueMachineTranslation,
  authorizeCaller,
  authorizeIdentity,
  parseEnqueuePayload,
  identityOf,
  type EnqueueMtCell,
  type EnqueueMtData,
  type EnqueueMtResult,
  type MtAuthFailure,
  type MtCallerIdentity,
  type ParsedEnqueuePayload,
} from './enqueue';

export { mtWorkerScheduled, runMtWorker, type MtWorkerDeps, type MtWorkerReport } from './worker';

// The provider seam. `TranslationProvider` itself lives in `@locapush/shared`, because
// it is a contract both sides of the system talk about; what is here is the one
// implementation of it and the registry that names it. Adding an engine is a new
// file in `providers/` and one case in that switch -- see `docs/mt-providers.md`.
export {
  translationProviderFor,
  claudeTranslationProvider,
  googleTranslationProvider,
  googleTranslateClient,
  googleCloudProjectId,
  deeplTranslationProvider,
  deeplClient,
  deeplBaseUrl,
  DEEPL_API_KEY,
  cachedLanguageCatalog,
  sharedLanguageCatalog,
  matchLocale,
  providerOutage,
  sharedProviderOutage,
  OUTAGE_TTL_MS,
  HttpStatusError,
  isHttpStatusError,
  type MtProviderConfig,
  type ClaudeProviderOptions,
  type GoogleProviderOptions,
  type GoogleTranslateClient,
  type DeeplProviderOptions,
  type DeeplClient,
  type LanguageCatalog,
  type CatalogLoader,
  type CatalogCacheOptions,
  type ProviderOutage,
  type ProviderOutageOptions,
} from './providers';

// Credentials, and the rule that a missing one breaks neither the deploy nor a
// run. `secrets.ts` is where the firebase-functions and firebase-tools behaviour
// behind that is measured rather than recalled.
export { optionalSecret, type OptionalSecret } from './secrets';

export {
  ANTHROPIC_API_KEY,
  anthropicBatchClient,
  type MtBatchClient,
  type MtBatchIndividualResponse,
  type MtBatchRequest,
} from './client';

export {
  buildTranslationRequest,
  classifyBatchResult,
  customIdFor,
  validateTranslation,
  type MtClassifiedResult,
  type MtRejection,
  type MtTranslationRequestInput,
  type MtValidationInput,
  type MtVerdict,
} from './request';

// The counters' shape, keys, arithmetic and rates now live in `@locapush/shared`, so
// the panel can read what this worker writes. Only the Firestore increment is
// local, because it needs `FieldValue`.
export { mtUsageIncrement } from './usage';
