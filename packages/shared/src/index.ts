/**
 * `@locapush/shared` — the contract shared by the panel, the Cloud Functions and the CLI.
 *
 * The package is source-only and dependency-free: it must stay importable from both the web SDK
 * and firebase-admin, so nothing here may reach for either.
 */

export type {
  LocapushTimestamp,
  ProjectPlatform,
  MtModel,
  MemberRole,
  KeyType,
  PlaceholderType,
  HistoryEventKind,
  MtQueueReason,
  MtQueueState,
  Placeholder,
  ProjectDoc,
  KeyDoc,
  KeyHistoryDoc,
  ReleaseDiff,
  ReleaseDoc,
  ReleaseOutcome,
  MemberDoc,
  MtQueueDoc,
} from './firestore';
export {
  DEFAULT_MT_MODEL,
  DEFAULT_AUTO_RETRANSLATE_OUTDATED,
  NEVER_PUBLISHED_VERSION,
  SYSTEM_MT_ACTOR,
  RELEASE_DOC_ID_WIDTH,
  KEY_NAME_PATTERN,
  releaseDocId,
  isProjectArchived,
  mtQueueDocId,
  isValidKeyName,
  namespaceOf,
} from './firestore';

// Every value that names a deployment (project, bucket, region, operator domain and workspace).
export {
  PRODUCTION_PROJECT_ID,
  DEMO_PROJECT_ID,
  FUNCTIONS_REGION_DEFAULT,
  PRODUCTION_HOSTING_ORIGIN,
  PRODUCTION_HOSTING_SITE,
  PRODUCTION_BUNDLES_BUCKET,
  PUBLIC_SITE,
  OPERATOR_EMAIL_DOMAIN,
  OPERATOR_WORKSPACE_ID,
  OPERATOR_NAME,
  UNLIMITED_WORKSPACES,
  SDK_REPOSITORY,
} from './deployment';

export {
  ALLOWED_EMAIL_DOMAIN,
  ALLOWED_EMAIL_PATTERN_SOURCE,
  ALLOWED_EMAIL_PATTERN,
  isAllowedEmail,
} from './auth-domain';

export type { AuthConfigDoc } from './auth-config';
export {
  AUTH_CONFIG_DOC_PATH,
  DEFAULT_ALLOWED_EMAIL_DOMAINS,
  isValidDomain,
  effectiveAllowedDomains,
  emailDomain,
  isAllowedEmailFor,
} from './auth-config';

export type {
  WorkspaceRole,
  WorkspaceDoc,
  WorkspaceMemberDoc,
  WorkspaceInviteDoc,
  ProjectOnboarding,
  ActivityDoc,
  WaitlistDoc,
  MetricDoc,
  LocaleScopedMember,
} from './workspaces';
export {
  WORKSPACE_ROLES,
  DEFAULT_WORKSPACE_ID,
  MCP_SPACE_PREFIX,
  isMcpSpace,
  panelRole,
  isWorkspaceRole,
  canEditKeys,
  canPublish,
  canEditProjectSettings,
  canManageMembers,
  canArchiveProject,
  canManageEngineKeys,
  canWriteLocale,
  canAssignRole,
  workspaceRoleForLegacyMember,
} from './workspaces';

// Company domains (ruling 2026-11-09): who may be invited from outside locapush.com.
export type {
  CompanyDoc,
  CompanyDomainProblem,
  CompanyDomainCheck,
  CompanyNameCheck,
} from './companies';
export {
  COMPANIES_COLLECTION,
  COMPANY_NOT_REGISTERED,
  MAX_COMPANY_NAME_LENGTH,
  PUBLIC_MAIL_DOMAINS,
  canManageCompanies,
  canViewCompanies,
  checkCompanyDomain,
  checkCompanyName,
  isInvitableEmail,
} from './companies';

export type { ActivityType, ImportFileFormat, ImportHistoryDoc } from './activity';
export {
  ACTIVITY_TYPES,
  IMPORT_FILE_FORMATS,
  isActivityType,
  isImportFileFormat,
  actorNameFromEmail,
  actorDisplayName,
  activitySummary,
  importChangeSummary,
} from './activity';

export type { MemberWrite, AddMemberInput, RemoveMemberInput } from './members';
export {
  memberUidsAfterAdd,
  memberUidsAfterRemove,
  addMemberWrites,
  removeMemberWrites,
} from './members';

export type { TextDirection, ManifestLocaleEntry, BundleManifest, LocaleBundle } from './bundle';
export {
  MANIFEST_CACHE_CONTROL,
  BUNDLE_CACHE_CONTROL,
  BUNDLE_HASH_LENGTH,
  BUNDLES_BUCKET,
  DEFAULT_BUNDLE_BASE_URL,
  manifestPath,
  localeBundlePath,
  localeBundleRelativePath,
  shipsTranslation,
  shipsString,
  localesWithNothingToShip,
} from './bundle';

export {
  SDK_PACKAGE_NAME,
  SDK_GIT_URL,
  SDK_GIT_REF,
  SDK_PACKAGE_PATH,
  SDK_GIT_TRANSPORTS,
} from './sdk';

export type {
  PublicFetch,
  BundleHasher,
  ServingCheckInput,
  ServingProblem,
  ServingReport,
} from './serving-check';
export { checkBundleServing } from './serving-check';

export type {
  ByoEngine,
  EngineKeyRefusal,
  EngineKeyStatus,
  EngineKeyStatusResponse,
  SetEngineKeyResponse,
} from './engine-keys';
export {
  BYO_ENGINES,
  BYO_KEY_ENCRYPTION_KEY,
  MAX_ENGINE_KEY_LENGTH,
  engineKeyDocPath,
  engineKeySuffix,
  isByoEngine,
} from './engine-keys';

export type { MtCredentialState } from './mt-credentials';
export {
  SECRETS_WITH_A_VERSION,
  MT_PROVIDER_SECRET,
  mtCredentialState,
  chainMissingSecrets,
} from './mt-credentials';

export type {
  LocaleCoverage,
  CoverageByLocaleInput,
  LowestCoverageEntry,
  CoverageBreakdown,
} from './coverage';
export {
  coverageByLocale,
  coveragePercent,
  reviewedPercent,
  coverageBreakdown,
  coverageBreakdownLabel,
  fullyTranslatedLocales,
  lowestCoverage,
} from './coverage';

export type { RollupInput } from './rollup';
export { ROLLUP_PRECEDENCE, rollupStatus, rollupCounts } from './rollup';

export type { LocaleInfo } from './locales';
export {
  LOCALES,
  findLocale,
  resolveLocale,
  searchLocales,
  isRtlLocale,
  localeFallbackChain,
} from './locales';

export type {
  MtProvider,
  TranslationRef,
  TranslationRequest,
  TranslationFailure,
  TranslationSuccess,
  TranslationRejection,
  TranslationResult,
  TranslationProvider,
  TranslationBatchProvider,
  ProviderUnavailable,
  MtCapability,
  MtCapabilityQuery,
  MtChainSkip,
  MtChainStep,
} from './mt-provider';
export {
  MT_PROVIDERS,
  DEFAULT_MT_PROVIDER,
  DEFAULT_MT_PROVIDER_CHAIN,
  LEGACY_MT_PROVIDER_FIELD,
  CAN_TRANSLATE,
  cannotTranslate,
  isMtProvider,
  legacyMtProviderFault,
  resolveMtProviderChain,
  pluralCategoriesExceedSource,
  plainTextCapability,
  engineKeyTypeCapability,
  chainKeyTypeCapability,
  providerCapability,
  mtChainCandidates,
  supportsBatchLifecycle,
  unavailableProvider,
} from './mt-provider';

export type { MtUsageTotals, MtUsageByBucket, MtUsageDelta } from './mt-usage';
export {
  MT_USAGE_FIELD,
  mtUsageMonth,
  mtUsageBucketKey,
  emptyMtUsageTotals,
  addMtUsage,
  isEmptyMtUsage,
} from './mt-usage';

export type { MtModelRate, MtUsageTotalsLike, MtBilling } from './mt-pricing';
export type { MtUsageBucket } from './mt-usage';
export { MT_USAGE_DEFAULT_VARIANT, parseMtUsageBucketKey, charactersSentInMonth } from './mt-usage';
export {
  MT_RATES_READ_ON,
  MT_PROVIDER_BILLING,
  MT_MODEL_RATES,
  MT_BATCH_PRICE_MULTIPLIER,
  MT_CACHE_WRITE_MULTIPLIER,
  MT_CACHE_READ_MULTIPLIER,
  mtUsageCostUsd,
} from './mt-pricing';

export type { PluralCategory, ParsedIcuPlural, PluralValidation } from './plural';
export {
  PLURAL_CATEGORY_ORDER,
  pluralCategories,
  parseIcuPlural,
  buildIcuPlural,
  inferKeyType,
  hasUneditableIcuSyntax,
  validatePluralCategories,
  extractPlaceholders,
  placeholdersMatch,
  messageShowsNumber,
  categoriesShowingNumber,
  categoriesMissingNumber,
  ICU_CONSTRUCT_KEYWORDS,
  rendersAsIcu,
  brokenIcuQuoting,
  normalizeIcuQuoting,
} from './plural';

export type {
  TranslationStatus,
  KeyState,
  ImportConflictRule,
  ImportedStatus,
  ImportSkipReason,
  CreateKeyStateInput,
  EditSourceInput,
  EditTargetInput,
  FillMachineInput,
  MarkReviewedInput,
  ApplyImportInput,
  MachineTranslationNeedInput,
  StatusCountsInput,
  LocaleSetInput,
  OutdatingResult,
  ApplyImportResult,
} from './status';
export {
  TRANSLATION_STATUSES,
  createKeyState,
  editSource,
  editTarget,
  fillMachine,
  markReviewed,
  applyImport,
  canImportNewKey,
  localesNeedingMachineTranslation,
  statusCounts,
  addLocales,
  removeLocales,
} from './status';

// M4 bulk translate: the `translationRuns` document, the planning rule, and the callables' wire shapes.
export type {
  TranslationRunStatus,
  TranslationRunMode,
  TranslationRunScope,
  TranslationRunLocaleProgress,
  TranslationRunDoc,
  TranslationRunPreviousDoc,
  PlannableKey,
  PlannedCell,
  TranslationPlanInput,
  TranslationPlan,
  TranslationScopeRequest,
  EstimateTranslationRequest,
  EstimateTranslationResult,
  RunBulkTranslationRequest,
  RunBulkTranslationResult,
  StopTranslationRunRequest,
  StopTranslationRunResult,
  UndoTranslationRunRequest,
  UndoTranslationRunResult,
  UndoRefusalReason,
} from './translation-runs';
export {
  TRANSLATION_RUN_BATCH_SIZE,
  TRANSLATION_RUN_UNDO_WINDOW_MS,
  TRANSLATION_RUN_MODES,
  isTranslationRunMode,
  cellInRunScope,
  replacePermission,
  planTranslationCells,
} from './translation-runs';
