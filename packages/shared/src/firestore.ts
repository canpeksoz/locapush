/**
 * Firestore document shapes.
 *
 * These types are consumed by both the web SDK (panel) and firebase-admin (Cloud Functions), so
 * the package must not depend on either. Timestamp fields are therefore declared as the wire
 * shape both SDKs expose rather than as an SDK `Timestamp` class.
 */

import type { LocaleCoverage } from './coverage';
import type { MemberRole } from './members';
import type { MtProvider } from './mt-provider';
import type { MtUsageByBucket } from './mt-usage';
import type { TranslationStatus } from './status';
import type { ProjectOnboarding } from './workspaces';

/** The structural shape a Firestore timestamp has in both SDKs. */
export type LocapushTimestamp = { seconds: number; nanoseconds: number };

/** The client platform a project ships to; it decides the export format. */
export type ProjectPlatform = 'flutter' | 'ios' | 'android' | 'react_native';

/** The Claude model used for machine translation. */
export type MtModel = 'claude-sonnet-5' | 'claude-opus-5';

/** A member's permission level inside one project; declared beside the writes that maintain it. */
export type { MemberRole };

/** Whether a key holds one string or an ICU plural form per category. */
export type KeyType = 'text' | 'plural';

/** The runtime type a placeholder interpolates. */
export type PlaceholderType = 'string' | 'int' | 'double';

/** What a history entry records; the drawer renders one sentence per entry from this. */
export type HistoryEventKind = 'created' | 'edited' | 'machine' | 'reviewed' | 'imported';

/** Why a cell was queued for machine translation. */
export type MtQueueReason = 'empty' | 'outdated';

/**
 * Where a queued machine translation has got to.
 *
 * `unroutable` IS NOT `failed`, and the difference is the one the retry budget
 * rests on. `failed` means a translation was ATTEMPTED and did not work — an
 * engine refused it, or it came back with the placeholders mangled — and it
 * carries an `attempts` count that was spent learning that. `unroutable` means
 * no engine in the cell's chain could take it at all: nothing was called,
 * nothing was billed, and `attempts` stays exactly where it was. Folding the two
 * together would make `attempts > 0` stop meaning "this cost something", which
 * is the rule `docs/mt-providers.md` states in the worker's own table.
 *
 * A NEW MEMBER RATHER THAN `failed` PLUS A FIELD, decided on 2026-09-11 by the
 * product owner's third ruling. A distinguishing field would be read by nobody
 * who did not already know to look: every existing `state === 'failed'` branch
 * would silently absorb it and call it a failed translation. A new union member
 * is a compile error at every exhaustive reader instead — the fail-closed
 * direction — and it is what lets the panel filter for exactly these cells and
 * the enqueue callable put them back to `pending` on a re-run.
 *
 * It is TERMINAL: the worker does not look at it again. That is the point. An
 * unroutable cell left `pending` is re-routed, re-asked and re-logged on every
 * run for as long as the chain stays the same — 288 times a day for an answer
 * that is arithmetic — and is invisible in the panel the whole time.
 */
export type MtQueueState = 'pending' | 'in_flight' | 'done' | 'failed' | 'unroutable';

/** The model a project uses for machine translation unless it opts into another one. */
export const DEFAULT_MT_MODEL: MtModel = 'claude-sonnet-5';

/** Re-translating invalidated strings is opt-in, so an edit never silently costs tokens. */
export const DEFAULT_AUTO_RETRANSLATE_OUTDATED = false;

/** `publishedVersion` before a project has ever published a bundle. */
export const NEVER_PUBLISHED_VERSION = 0;

/** `updatedBy` on a document written by the machine-translation worker rather than a person. */
export const SYSTEM_MT_ACTOR = 'system:mt';

/** One interpolation slot in a translatable string. */
export interface Placeholder {
  name: string;
  type: PlaceholderType;
}

/** `projects/{projectId}` */
export interface ProjectDoc {
  name: string;
  platform: ProjectPlatform;
  /** The locale authors write in, e.g. `en`. */
  sourceLocale: string;
  /** Target locales, excluding the source locale. */
  locales: string[];
  /** The subset of `locales` that render right-to-left. */
  rtlLocales: string[];
  /**
   * The uids in this project's `members` subcollection, denormalised onto the
   * project document.
   *
   * It exists because a `members` subcollection cannot back a "list my
   * projects" query. Firestore evaluates a collection query's rule once, with
   * no document bound, so `exists(.../members/$(uid))` has no `projectId` to
   * resolve and the query is refused outright -- measured: `list` on
   * `projects` returns PERMISSION_DENIED with "Null value error" even for a
   * member. A rule can only scope a query against a field of the documents it
   * returns, so the membership has to be readable from the project document
   * itself. `members/{uid}` remains the source of truth for role and email.
   */
  memberUids: string[];
  /**
   * The number of documents in this project's `keys` subcollection, denormalised onto the project
   * document.
   *
   * It exists because the projects list shows "1,284 keys" per project, and a list of projects
   * cannot read every key of every project to count them. Maintained wherever keys are created and
   * deleted, in the same write.
   */
  keyCount: number;
  /** The latest published bundle version; `0` means never published. */
  publishedVersion: number;
  /**
   * True when the draft holds changes the published bundle does not.
   *
   * This stays the cheap boolean: it answers "is there anything to publish" for a project the
   * panel has not opened. The COUNT of what is unpublished is not stored here — see
   * {@link KeyDoc.dirty}.
   */
  draftDirty: boolean;
  autoRetranslateOutdated: boolean;
  mtModel: MtModel;
  /**
   * The ORDERED chain of engines this project offers a cell to, defaulting to
   * {@link DEFAULT_MT_PROVIDER_CHAIN}.
   *
   * The first engine that is configured, supports the target locale and supports
   * the key type wins; the rest are never called. Read it through
   * `resolveMtProviderChain`, never directly, so the default and the sanitising
   * live in one place.
   *
   * OPTIONAL, and stored as written rather than validated on read: it is a
   * Firestore array, so `resolveMtProviderChain` drops names this build cannot
   * construct and falls back rather than trusting it.
   *
   * THERE WAS A SINGULAR `mtProvider` BESIDE THIS AND IT IS DELETED — field,
   * read path and compatibility branch, on the product owner's ruling of
   * 2026-09-11. `mtModel` is NOT that field and stays: it names a Claude model,
   * which is a different question from which engine answers. A document that
   * still carries `mtProvider` is refused rather than interpreted; see
   * `legacyMtProviderFault` in `mt-provider.ts` for both readers and the
   * sentence they say.
   */
  mtProviderChain?: readonly MtProvider[];
  /**
   * What machine translation has spent, keyed `${YYYY-MM}#${provider}#${variant}` — tokens for a
   * token-billed engine, characters sent for a per-character one.
   *
   * A denormalised counter for the same reason as {@link ProjectDoc.keyCount}: the panel must be
   * able to show a running total from a project it has already loaded, and `mtQueue` is a
   * collection no client may read at all. Absent until the worker has landed a result.
   *
   * Tokens rather than dollars, deliberately — a stored dollar figure is a rate frozen at write
   * time, and re-reading it after a price change gives a number that is neither the old bill nor
   * the new one. Money is computed on read, in `mt-pricing.ts`. The key carries the model as well
   * as the month because {@link ProjectDoc.mtModel} can change mid-month and the two models do not
   * cost the same, so a month-only token count is a number no rate can price. The PROVIDER segment
   * is there for the same reason one level up: Google bills per character and Claude per token, and
   * a bucket that did not say which engine wrote it was priced by a Claude rate table — which is
   * how the panel's cost estimate came out fourteen times too small. See `mt-usage.ts` for the
   * whole argument.
   */
  mtUsage?: MtUsageByBucket;
  /**
   * The workspace this project belongs to (redesign M2). Optional in the type only: since Item 1
   * (2026-11-05) access is derived from workspace membership alone, so a project without it is
   * reachable by NOBODY from a client, and every callable refuses it the way it refuses a
   * non-member (the legacy `members/{uid}` documents grant nothing). Set by `createProject` on
   * new projects and by `scripts/bootstrap-workspace.mjs` on existing ones; a client may never
   * change it once set (`firestore.rules` pins it on every workspace update branch).
   */
  workspaceId?: string;
  /** The onboarding wizard's progress (redesign M5). Optional; absent reads as not started. */
  onboarding?: ProjectOnboarding;
  /**
   * Archived (item 5b): hidden from Home and the project switcher by default, nothing else.
   * OPTIONAL and additive; absent or `false` reads as not archived. Set and cleared only by a
   * workspace Owner or Admin (`firestore.rules`, the archive branch). Archiving does not touch
   * releases or the published bundle: a shipped app keeps downloading the last release, because
   * the bundle bucket never consults this document.
   */
  archived?: boolean;
  /** When the project was archived; present only while `archived` is true. */
  archivedAt?: LocapushTimestamp;
  /** The uid that archived it; present only while `archived` is true. */
  archivedBy?: string;
  /**
   * Held while a publish or rollback runs (`functions/src/publish/lease.ts`), so two of them can
   * never interleave and leave an older manifest live. Server-only; absent when idle.
   */
  publishLease?: { owner: string; expiresAt: LocapushTimestamp };
  createdAt: LocapushTimestamp;
  updatedAt: LocapushTimestamp;
}

/** `projects/{projectId}/keys/{keyId}` — the document id is the key name. */
export interface KeyDoc {
  /** Dotted lowercase name, unique per project, e.g. `app.home.title`. */
  name: string;
  /** First segment of `name`, denormalized so the panel can filter without a prefix scan. */
  namespace: string;
  description: string;
  tags: string[];
  type: KeyType;
  placeholders: Placeholder[];
  /** Locale to string, including the source locale; plural values are ICU strings. */
  translations: Record<string, string>;
  /** Locale to lifecycle state, including `source` for the source locale. */
  status: Record<string, TranslationStatus>;
  sourceUpdatedAt: LocapushTimestamp;
  updatedAt: LocapushTimestamp;
  /**
   * True when this key has changed since the last publish. Set by whatever changes the key,
   * cleared by `publish`.
   *
   * THE RULE, in one sentence: **`dirty` means something that reaches the published bundle
   * changed, and the only thing that reaches the bundle is translations.**
   *
   * That is not a preference, it is what {@link LocaleBundle} says — it carries `locale`, `dir`
   * and `strings` (key name to ICU string), and nothing else. A key's `description`, `tags`,
   * `type` and `placeholders` never leave this database: the SDK reads plural handling out of the
   * ICU string itself, so not even `type` is published. Editing any of them is a real edit and
   * moves `updatedAt`; none of them is something to PUBLISH, and marking a key dirty for one puts
   * it into a count that only a publish takes it out of, for a change no publish carries.
   *
   * Decided by the product owner on 2026-09-10 after the bundle contract was checked against this
   * rule field by field.
   *
   * The panel's "23 unpublished changes" is a Firestore `count()` aggregate over
   * `where('dirty','==',true)`, so the unit is KEYS TOUCHED since the last publish, not individual
   * cell edits: editing eight locales of one key still reads as one. `ProjectDoc.draftDirty`
   * remains the cheap boolean for "is there anything at all to publish".
   */
  dirty: boolean;
  /** A uid, or `system:mt` for machine translation. */
  updatedBy: string;
  /** Set when a machine translation was rejected by validation. */
  mtError?: string;
  /**
   * Target locale to the reason no engine in the chain could translate it —
   * the queue's `unroutable` state, mirrored where a client can see it.
   *
   * WHY IT IS MIRRORED AT ALL. `firestore.rules` denies clients every read of
   * `projects/{id}/mtQueue`, so the state that actually decides this is
   * unreadable in the browser by design. The product owner's third ruling asks
   * for an unroutable cell to be FILTERABLE IN THE PANEL, and a panel that
   * cannot read the queue can only do that from a field on something it can
   * read. `mtError` is the existing precedent for exactly this move — a
   * machine-translation complaint carried on the key so a human is told which
   * one needs a hand.
   *
   * A MAP RATHER THAN A FLAG, because unroutability is per cell: `ar` may be
   * unroutable on a plural key while `de` is not, and one boolean would hide
   * which column to look at. The reason is stored per locale rather than derived
   * because only the worker knows the whole answer — the panel can re-derive the
   * plural arithmetic, but not "Claude has no credential in this deployment" or
   * "DeepL does not carry this locale".
   *
   * WRITTEN ONCE, when the cell goes terminal, and cleared for a locale when a
   * machine translation lands there. It can therefore be STALE in exactly one
   * direction: a locale a person filled by hand keeps its mark until something
   * machine-translates it. Readers must treat an entry as spent unless that
   * locale is still a hole — `unroutableLocales` in the panel's
   * `routes/keys/filtering.ts` is the one place that rule lives, and reading the
   * status map beside this one is cheaper than a write per human edit.
   */
  mtUnroutable?: Record<string, string>;
  /**
   * Target locale to the reason its last machine translation FAILED — the queue's terminal
   * `failed` state, mirrored where a client can see it, for the same reason as `mtUnroutable`.
   *
   * WHY IT EXISTS, found 2026-11-04 from the product owner's report: "I filter the untranslated
   * keys, press translate, some translate and some do not." Every cell that did not came back
   * `failed` — retries exhausted, a placeholder the engine mangled, a translation validation
   * refused — and that state lived only in `mtQueue`, which the browser cannot read. The cell
   * stayed `empty`, the key stayed in the Empty filter, and nothing on screen said why. `mtError`
   * covered one of the three causes and nothing in the panel ever read it.
   *
   * Same lifetime as `mtUnroutable`: written when the cell goes `failed`, cleared for that locale
   * when a machine translation lands there, and stale in one direction only — a person filling the
   * cell by hand clears nothing, so a reader treats a mark as spent unless the locale is still a
   * hole (`failedLocales` in the panel's `routes/keys/filtering.ts`).
   */
  mtFailed?: Record<string, string>;
  /**
   * True when a person retired this key from the redesigned editor's key sheet (M3).
   *
   * OPTIONAL AND ADDITIVE, and absent means "not deprecated": every key written before M3 reads as
   * live. The redesign never hard-deletes from the key sheet (brief section 3.1, M3 item 3), so a key
   * nobody wants any more is marked rather than removed. It is metadata, like `tags`: it does not
   * reach `LocaleBundle` and does not set `dirty`. The publisher does not read it, so a deprecated
   * key still ships (ruling, item 3: pinned by the bundle contract tests). What it changes is
   * the panel's defaults: hidden from the editor, its counts and exports, and never bulk translated
   * (`runs/runs.ts` drops it from every run's scope).
   */
  deprecated?: boolean;
}

/** `projects/{projectId}/keys/{keyId}/history/{historyId}` */
export interface KeyHistoryDoc {
  kind: HistoryEventKind;
  /**
   * Absent on a key-level event. "Key created via ARB import" belongs to no single locale, so the
   * field is omitted rather than filled with the source locale.
   */
  locale?: string;
  /**
   * How many locales one `imported` entry wrote, on a key that already existed.
   *
   * The drawer's sentence for a locale-less import names a NUMBER — "Imported from a file by you,
   * across 3 locales" — and the count is not recoverable from anything else in the document, so it
   * is stored. Present only on an `imported` entry for an EXISTING key, which is what makes its
   * absence meaningful: an import that CREATED the key writes no count and still reads as "Key
   * created by a file import", and so does an entry written before this field existed. `0` is a
   * real value — an import that changed only the description wrote no locale at all.
   */
  localeCount?: number;
  /**
   * The engine that produced a `kind: 'machine'` entry.
   *
   * Written on every machine entry, so a translation always says which engine
   * produced it. Absent on every other kind — a human edit has no provider — and
   * on machine entries written before this field existed, which is what makes
   * its absence readable rather than ambiguous.
   */
  provider?: MtProvider;
  /** Set when the change came through the Locapush MCP connector (`functions/src/mcp/`). */
  via?: 'mcp';
  before: string;
  after: string;
  status: TranslationStatus;
  at: LocapushTimestamp;
  by: string;
}

/** How one published version differs from the one before it. */
export interface ReleaseDiff {
  added: number;
  changed: number;
  removed: number;
}

/** `projects/{projectId}/releases/{version}` — the document id is the zero-padded version. */
export interface ReleaseDoc {
  version: number;
  publishedAt: LocapushTimestamp;
  publishedBy: string;
  keyCount: number;
  /**
   * The locales this release's bundle actually carries, source first.
   *
   * NOT the project's target list. Since 2026-09-15 a target with no translated string at all is
   * left out of the bundle entirely (`bundle-build.ts`, rule 3), so this is a subset of
   * `sourceLocale` plus {@link ProjectDoc.locales} and a release history row is a record of what
   * that release could serve.
   */
  locales: string[];
  diff: ReleaseDiff;
  /** Optional note typed in the publish confirm step, shown in the release history. */
  note?: string;
  /**
   * Coverage per locale as it stood at publish time.
   *
   * Read ONLY where the keys are not loaded — the projects list and the release history. Every
   * screen inside a project computes coverage live from the keys it already has, so this snapshot
   * is never the answer to "what is coverage now".
   */
  coverage: Record<string, LocaleCoverage>;
  /**
   * Set when this release was published by rolling back to an earlier version.
   *
   * The version is always a single monotonic integer displayed as `v<n>`; there is no major/minor.
   * A rollback therefore still moves forward, and the panel renders such a release as
   * `v16 · rollback to v11` so the jump in the number explains itself.
   */
  rolledBackTo?: number;
}

/**
 * What the `publishRelease` and `rollbackRelease` callables answer with.
 *
 * NOT a document — it is the wire shape of one call — and it lives here anyway, beside
 * {@link ReleaseDoc}, because it is the other half of the same contract and both sides of the
 * wire have to agree on it. It was declared twice until 2026-09-11: once in
 * `functions/src/publish/publish.ts`, which produces it, and once in the panel, which consumes
 * it, because the panel cannot import from `functions/` — `firebase deploy` uploads that
 * directory on its own and it is not a workspace dependency. `@locapush/shared` is the one place both
 * DO import, so the declaration is here and a field added to one side can no longer be missed by
 * the other.
 *
 * The panel still narrows a response rather than trusting this type: `httpsCallable` types its
 * result by assertion and never checks it, so a deployed function older than the panel would
 * otherwise flow straight into a sentence. See `readOutcome` in `routes/publish/publish-callables.ts`.
 */
export interface ReleaseOutcome {
  version: number;
  /** ISO 8601, the same instant the manifest and the release document carry. */
  publishedAt: string;
  /**
   * Every locale in the bundle, source locale first — which is not every target the project has.
   *
   * A target no key ships a string in is omitted from the bundle (`bundle-build.ts`, rule 3), so
   * this list shrinks as untranslated locales drop out and grows back as they gain their first
   * string. THERE IS DELIBERATELY NO SECOND FIELD NAMING WHAT WAS OMITTED: the panel holds
   * {@link ProjectDoc.locales} and can subtract, and a wire field restating a subtraction is a
   * second source of truth that can disagree with this one.
   */
  locales: string[];
  keyCount: number;
  diff: ReleaseDiff;
  /** How many {@link KeyDoc.dirty} flags this run cleared. Zero for a rollback. */
  clearedDirtyKeys: number;
  /**
   * How many {@link KeyDoc.dirty} flags this run SET. Present only on a rollback, and the number
   * that answers "what did the rollback put back into the count".
   *
   * A publish and a rollback move the flags in opposite directions — one publishes the draft and
   * clears what it published, the other republishes old content and re-marks everything the draft
   * has moved past — so they are two fields rather than one signed number that a reader would have
   * to know the sign convention for.
   */
  markedDirtyKeys?: number;
  /** Present only on a rollback. */
  rolledBackTo?: number;
}

/** `projects/{projectId}/members/{uid}` */
export interface MemberDoc {
  role: MemberRole;
  email: string;
}

/** `projects/{projectId}/mtQueue/{queueId}` — server-only; the id is `${keyId}:${locale}`. */
export interface MtQueueDoc {
  keyId: string;
  locale: string;
  reason: MtQueueReason;
  requestedAt: LocapushTimestamp;
  /**
   * When an engine was actually reached, added 2026-09-15.
   *
   * `requestedAt → startedAt` is the wait, and `startedAt → finishedAt` is the work. Before these
   * two fields the split was unrecoverable after the fact: `requestedAt` was the only timestamp on
   * this document, the `in_flight` write carried none, and the one-call providers never go
   * `in_flight` at all — so a Google cell went `pending → done` with no intermediate observation of
   * any kind, and "was that two minutes the schedule or the API?" had no answer anywhere.
   *
   * Absent on a cell nothing has picked up yet, and on every cell written before this existed.
   */
  startedAt?: LocapushTimestamp;
  /** When a terminal verdict was written: done, failed or unroutable. See {@link MtQueueDoc.startedAt}. */
  finishedAt?: LocapushTimestamp;
  /**
   * The provider this bulk action asked for, overriding the project's setting.
   *
   * Written at enqueue time and never rewritten. Absent means "follow the
   * project's setting", which is what makes the answer to "the default changed
   * while cells were queued" come out right: a cell that carries no override
   * follows the setting that is true when it is actually submitted, and a cell
   * that carries one keeps it.
   */
  providerOverride?: MtProvider;
  /**
   * The provider this cell was actually handed to, written beside `batchId` at
   * submit time and left in place on the result.
   *
   * PINNED AT SUBMIT, not resolved at read: `batchId` belongs to the engine that
   * issued it, so polling an in-flight cell against anything else is nonsense.
   * It is also what makes the recorded provider TRUE — the engine that produced
   * this translation, not whatever the project document says today.
   */
  provider?: MtProvider;
  /** Set once the item has been handed to the provider's batch lifecycle. */
  batchId?: string;
  /**
   * M4: the bulk-translate run this cell belongs to (`projects/{p}/translationRuns/{runId}`).
   *
   * Written only by `runBulkTranslation`; a client cannot set it, because the enqueue callable's
   * parser never passes it through. When present, the worker reports this cell's outcome to the
   * run's counters and records the value it replaced for undo.
   */
  runId?: string;
  /**
   * M4: what existing text this cell may REPLACE, beyond the hole/outdated rule `reason` carries.
   *
   * `'machine'` lets the result replace an earlier machine translation; `'reviewed'` lets it
   * replace a machine OR a reviewed one. Absent on every cell not written by a bulk run, which is
   * what keeps the pre-M4 rule — fill a hole, refresh an outdated cell when asked — exact.
   */
  replace?: 'machine' | 'reviewed';
  state: MtQueueState;
  attempts: number;
  error?: string;
  /**
   * What this one cell's request and response were billed, once a result has landed.
   *
   * Per-cell as well as aggregated onto {@link ProjectDoc.mtUsage}, because the aggregate answers
   * "what has this cost" and only the per-cell numbers answer "which cells are expensive". A cell
   * that never came back carries neither.
   */
  inputTokens?: number;
  outputTokens?: number;
}

/** Release document ids are zero-padded to this width so lexical order matches numeric order. */
export const RELEASE_DOC_ID_WIDTH = 6;

/** Release ids sort lexically in Firestore, so the version is zero-padded to a fixed width. */
export function releaseDocId(version: number): string {
  return String(Math.trunc(version)).padStart(RELEASE_DOC_ID_WIDTH, '0');
}

/**
 * Whether a project is archived (item 5b). Only a literal `true` counts: an absent field, `false`,
 * or a value of the wrong type is an active project, so a malformed document is never hidden.
 */
export function isProjectArchived(project: Pick<ProjectDoc, 'archived'>): boolean {
  return project.archived === true;
}

/** One queue document per cell, so a re-request collapses onto the request already in flight. */
export function mtQueueDocId(keyId: string, locale: string): string {
  return `${keyId}:${locale}`;
}

/**
 * Key names are dotted lowercase paths: each segment is alphanumeric, may contain underscores,
 * and neither a leading, trailing nor doubled separator is allowed.
 */
export const KEY_NAME_PATTERN = /^[a-z0-9]+(?:[._][a-z0-9]+)*$/;

/** A key name is valid only if it is a whole match for the dotted-lowercase grammar. */
export function isValidKeyName(name: string): boolean {
  return KEY_NAME_PATTERN.test(name);
}

/** A key's namespace is the first dotted segment of its name, which is how the panel groups keys. */
export function namespaceOf(name: string): string {
  const dot = name.indexOf('.');
  return dot === -1 ? name : name.slice(0, dot);
}
