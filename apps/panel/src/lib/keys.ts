/**
 * The keys collection: one read of every key in a project, and every write that
 * changes one.
 *
 * Reading everything is a decision, not laziness — see `docs/design-conflict-report.md`,
 * A6 and the measurement under it. The ⌘K search over translation text, the
 * status chips, the tag and namespace filters and the coverage percentages all
 * need the whole key set, and the Firestore Web SDK has no field projection, so
 * a narrower read is not available anyway. Virtualisation is render-only.
 *
 * Every write goes through `@locapush/shared`'s status module. Nothing here assembles
 * a `status` map by hand: `editSource` is the only thing that may decide a target
 * has gone `outdated`, and `editTarget` is the only thing that may call a string
 * `reviewed`. A second implementation of those rules is the bug this module
 * exists to prevent.
 *
 * EVERY FUNCTION HERE TAKES THE DATABASE AS ITS FIRST ARGUMENT. It used to close
 * over a module-level `db` imported from `@/lib/firebase`, which made this file
 * unimportable outside a browser: that module reads `import.meta.env` and
 * hard-codes the dev server's emulator ports, so merely importing `lib/keys.ts`
 * from a node test built a Firestore against the wrong project. That is why the
 * integration suite used to alias the specifier away in its own vitest config —
 * a test-owned workaround for a production module with no seam in it.
 *
 * A first positional `db` was chosen over the two alternatives because both of
 * those keep the import: a defaulted parameter has to NAME the singleton, and
 * naming it is exactly what drags `import.meta.env` back into the module graph
 * of everything that imports this file. So the singleton is imported once, at
 * the top of each component that calls these functions, the same way
 * `AuthProvider` imports `auth`. The components are the composition root; `lib/`
 * is given a database and never goes looking for one.
 */

import { useEffect } from 'react';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  arrayUnion,
  collection,
  doc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  writeBatch,
  type DocumentData,
  type Firestore,
  type Query,
  type QuerySnapshot,
} from 'firebase/firestore';
import {
  chainKeyTypeCapability,
  createKeyState,
  editSource,
  editTarget,
  extractPlaceholders,
  inferKeyType,
  localesNeedingMachineTranslation,
  markReviewed,
  namespaceOf,
  type HistoryEventKind,
  type KeyDoc,
  type KeyHistoryDoc,
  type KeyState,
  type KeyType,
  type MtProvider,
  type MtQueueReason,
  type Placeholder,
  type LocapushTimestamp,
  type TranslationStatus,
  shipsTranslation,
} from '@locapush/shared';

/**
 * One row of the grid: the document id plus the fields the grid actually reads.
 *
 * The field types are `Pick`ed off {@link KeyDoc} rather than re-declared, so
 * this cannot drift from the document shape. The timestamps are deliberately
 * absent: nothing on this screen renders them, and a normaliser that had to
 * produce them would have to invent values for a document that has not had its
 * server timestamps resolved yet.
 *
 * `translations` and `status` together make it structurally a `KeyState`, which
 * is what the shared rollup, coverage and status modules take.
 */
export type KeyRecord = { id: string } & Pick<
  KeyDoc,
  | 'name'
  | 'namespace'
  | 'description'
  | 'tags'
  | 'type'
  | 'placeholders'
  | 'translations'
  | 'status'
  | 'dirty'
  | 'updatedBy'
  // The panel cannot read `mtQueue` at all — `firestore.rules` denies it — so
  // this map is the only way a client learns that a cell was given the queue's
  // terminal `unroutable` state. See {@link KeyDoc.mtUnroutable}.
  | 'mtUnroutable'
  // The queue's terminal `failed` state, mirrored the same way and for the same reason: without
  // it a cell the worker gave up on is indistinguishable from one nobody asked for.
  | 'mtFailed'
  // M3: optional, and present on a record only when true, so every pre-M3 shape is unchanged.
  | 'deprecated'
>;

/** Every status a stored `status` map may legally hold. */
const KNOWN_STATUSES: readonly string[] = [
  'source',
  'empty',
  'machine',
  'reviewed',
  'outdated',
] satisfies readonly TranslationStatus[];

const KNOWN_KEY_TYPES: readonly string[] = ['text', 'plural'] satisfies readonly KeyType[];

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function asTextMap(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null) return {};
  const out: Record<string, string> = {};
  for (const [locale, text] of Object.entries(value as Record<string, unknown>)) {
    if (typeof text === 'string') out[locale] = text;
  }
  return out;
}

function asStatusMap(value: unknown): Record<string, TranslationStatus> {
  if (typeof value !== 'object' || value === null) return {};
  const out: Record<string, TranslationStatus> = {};
  for (const [locale, status] of Object.entries(value as Record<string, unknown>)) {
    if (typeof status === 'string' && KNOWN_STATUSES.includes(status)) {
      out[locale] = status as TranslationStatus;
    }
  }
  return out;
}

function asKeyType(value: unknown): KeyType {
  return typeof value === 'string' && KNOWN_KEY_TYPES.includes(value) ? (value as KeyType) : 'text';
}

const KNOWN_PLACEHOLDER_TYPES: readonly string[] = ['string', 'int', 'double'];

/** A placeholder with no usable name is dropped; an unknown type reads as `string`. */
function asPlaceholders(value: unknown): Placeholder[] {
  if (!Array.isArray(value)) return [];
  const out: Placeholder[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const raw = entry as Record<string, unknown>;
    const name = asString(raw.name);
    if (name === '') continue;
    const type = asString(raw.type);
    out.push({
      name,
      type: KNOWN_PLACEHOLDER_TYPES.includes(type) ? (type as Placeholder['type']) : 'string',
    });
  }
  return out;
}

/**
 * A document to a row, total: a malformed or half-written document yields a row
 * with holes rather than throwing, because one bad key must not blank the grid.
 * A status value nobody recognises is dropped, which the shared rollup then
 * reads as `empty` — the app would fall back to the source string, and that is
 * exactly what `empty` means.
 */
export function toKeyRecord(id: string, data: unknown): KeyRecord {
  const raw = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const name = asString(raw.name) === '' ? id : asString(raw.name);
  return {
    id,
    name,
    namespace:
      asString(raw.namespace) === '' ? (name.split('.')[0] ?? name) : asString(raw.namespace),
    description: asString(raw.description),
    tags: asStringArray(raw.tags),
    type: asKeyType(raw.type),
    placeholders: asPlaceholders(raw.placeholders),
    translations: asTextMap(raw.translations),
    status: asStatusMap(raw.status),
    dirty: asBoolean(raw.dirty),
    updatedBy: asString(raw.updatedBy),
    // Same normaliser as `translations`: locale to string. A half-written map
    // yields the entries that are strings rather than throwing, because one bad
    // key must not blank the grid.
    mtUnroutable: asTextMap(raw.mtUnroutable),
    mtFailed: asTextMap(raw.mtFailed),
    // Present only when true: an absent field and `false` both mean a live key, and leaving the
    // property off keeps every record the old UI and its tests build byte-for-byte what it was.
    ...(raw.deprecated === true ? { deprecated: true } : {}),
  };
}

/** One cache entry per project; the grid never holds a partial page of it. */
export function keysQueryKey(projectId: string): readonly unknown[] {
  return ['keys', projectId];
}

/**
 * THE query behind the grid, declared once.
 *
 * The one-shot read and the listener have to be the same query object shape, and
 * not two spellings of it: the SDK keys its watch targets by the query, so two
 * that differ in any way would open two targets and download the collection
 * twice. Building both from here is what makes them one target.
 */
function keysQuery(db: Firestore, projectId: string): Query<DocumentData, DocumentData> {
  return query(collection(db, 'projects', projectId, 'keys'));
}

/** A snapshot to the rows the grid holds, ordered by name. */
function keyRecordsFrom(snapshot: QuerySnapshot<DocumentData, DocumentData>): KeyRecord[] {
  // Sorted here, not with orderBy: this collection is read into the browser in
  // its entirety, so ordering it server-side buys nothing and only starts a
  // habit that ends in a composite index the moment a `where` joins it. The
  // house rule is one `where` and no more, with filtering and sorting in
  // memory. `fetchKeyHistory` below is the deliberate exception, and says why.
  return snapshot.docs
    .map((entry) => toKeyRecord(entry.id, entry.data()))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Ordered by name so the grid's reading order is the key namespace order. */
export async function fetchKeys(db: Firestore, projectId: string): Promise<KeyRecord[]> {
  return keyRecordsFrom(await getDocs(keysQuery(db, projectId)));
}

/**
 * The project's keys, kept current by a listener rather than re-read on every
 * visit.
 *
 * WHY A LISTENER (M3, C3). `docs/perf-keys-grid.md` measured the old shape: a
 * one-shot `getDocs` per mount, 5,000 documents and 1,221 ms to the first
 * painted row, EVERY time the Keys tab was opened. Two things fix that together
 * and neither is enough alone — `persistentLocalCache` in `lib/firebase.ts` so
 * the documents survive a reload, and this `onSnapshot` so the grid follows the
 * collection instead of asking for it again.
 *
 * WHY BOTH A QUERY FUNCTION AND A LISTENER. `useQuery` stays the owner of the
 * loading and error states and of the cache entry every mutation in this file
 * already writes to optimistically — replacing it would rewrite six mutation
 * hooks and their tests for no gain. `fetchKeys` is what answers the FIRST
 * render; the listener answers every render after it. Those two are the same
 * Firestore query (see {@link keysQuery}), so the SDK opens ONE watch target and
 * the documents come down once, not twice — measured, not assumed: the cold
 * route-enter number in `docs/perf-keys-grid.md` did not move when the listener
 * was added.
 *
 * WHY `staleTime: Infinity`. With a listener open, "stale" is not a question a
 * clock can answer — the snapshot is either the current state of the collection
 * or it is not. Left at the default of 0, react-query would refetch all 5,000
 * documents on every remount, every window focus and every reconnect, to be told
 * what the listener has already said. Explicit invalidations from the mutations
 * below still refetch, and are left alone deliberately: they also stand in for
 * the listener in jsdom, where `onSnapshot` never fires.
 *
 * TEARDOWN IS THE OTHER HALF. The effect returns `unsubscribe`, so leaving the
 * tab closes the watch; without it every visit would leave a live listener
 * behind and the page would accumulate one stream per visit. The soak
 * measurement in `docs/perf-keys-grid.md` is what would catch a regression here.
 */
export function useKeys(db: Firestore, projectId: string): UseQueryResult<KeyRecord[], Error> {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (projectId === '') return undefined;
    const cacheKey = keysQueryKey(projectId);
    return onSnapshot(
      keysQuery(db, projectId),
      (snapshot) => {
        // `setQueryData`, not `invalidateQueries`: the snapshot IS the new
        // answer, so re-reading the collection to learn what we have just been
        // told is exactly the refetch this change exists to remove.
        queryClient.setQueryData<KeyRecord[]>(cacheKey, keyRecordsFrom(snapshot));
      },
      () => {
        // A listener dies on a permission change, a signed-out token or a
        // network the SDK gave up on, and it does not restart itself. Handing
        // the question back to `useQuery` is what makes the failure visible:
        // either the refetch succeeds and the grid is correct again, or it fails
        // and the screen shows the error instead of stale rows it can no longer
        // keep current. Swallowing this is how a grid ends up quietly frozen.
        void queryClient.invalidateQueries({ queryKey: cacheKey });
      },
    );
  }, [db, projectId, queryClient]);

  return useQuery({
    // The database is NOT part of the cache key: a running panel has exactly one,
    // and putting it in the key would only make the cache miss whenever the
    // handle's identity changed for a reason the data does not care about.
    queryKey: keysQueryKey(projectId),
    queryFn: () => fetchKeys(db, projectId),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Which column a cell edit came from; the source column follows different rules. */
export type CellKind = 'source' | 'target';

export interface CellEditInput {
  /** The state the user was looking at, i.e. the row as the grid holds it. */
  state: KeyState;
  locale: string;
  sourceLocale: string;
  text: string;
}

/** What one cell edit changes, decided entirely by `@locapush/shared`. */
export interface CellEditPlan {
  next: KeyState;
  kind: CellKind;
  before: string;
  after: string;
  /** The edited locale's status after the transition. */
  status: TranslationStatus;
  /** Target locales this edit invalidated; only ever non-empty for a source edit. */
  outdatedLocales: string[];
  /** False when the stored text and status already say what the edit says. */
  changed: boolean;
}

/**
 * The pure half of a cell edit: the shared status module decides the new state,
 * and this only picks which of its two entry points applies.
 *
 * Editing the source locale must go through {@link editSource}, because that is
 * the one function that knows a changed source invalidates every translation
 * which claimed to render the old one.
 */
export function planCellEdit(input: CellEditInput): CellEditPlan {
  const before = input.state.translations[input.locale] ?? '';
  const previousStatus = input.state.status[input.locale];

  if (input.locale === input.sourceLocale) {
    const result = editSource(input.state, {
      sourceLocale: input.sourceLocale,
      text: input.text,
    });
    const after = result.state.translations[input.locale] ?? '';
    return {
      next: result.state,
      kind: 'source',
      before,
      after,
      status: result.state.status[input.locale] ?? 'source',
      outdatedLocales: result.outdatedLocales,
      changed: after !== before || result.outdatedLocales.length > 0,
    };
  }

  const next = editTarget(input.state, { locale: input.locale, text: input.text });
  const after = next.translations[input.locale] ?? '';
  const status = next.status[input.locale] ?? 'empty';
  return {
    next,
    kind: 'target',
    before,
    after,
    status,
    outdatedLocales: [],
    changed: after !== before || status !== previousStatus,
  };
}

export interface WriteCellEditInput extends CellEditInput {
  projectId: string;
  keyId: string;
  /** The uid the edit is attributed to, on both the key and the history entry. */
  uid: string;
}

/**
 * One cell edit, one batch.
 *
 * The key, its history entry and the project's `draftDirty` flag move together
 * because they are one fact: this project now holds a change the published
 * bundle does not. Splitting them would let a browser die between two writes
 * and leave a project that is dirty without saying so, or says so without being.
 */
export async function writeCellEdit(
  db: Firestore,
  input: WriteCellEditInput,
): Promise<CellEditPlan> {
  const plan = planCellEdit(input);
  // Re-saving the text that is already stored is not an edit: it must not dirty
  // the project, must not write a history entry, and — when it is the source
  // cell — must not outdate 55 locales.
  if (!plan.changed) return plan;

  const batch = writeBatch(db);
  const keyRef = doc(db, 'projects', input.projectId, 'keys', input.keyId);
  const at = serverTimestamp();

  batch.update(keyRef, {
    translations: plan.next.translations,
    status: plan.next.status,
    dirty: true,
    updatedAt: at,
    updatedBy: input.uid,
    // Only a source edit moves the yardstick, and it is the same `editSource`
    // call that marked the targets outdated — so the two are written together
    // or not at all.
    ...(plan.kind === 'source' ? { sourceUpdatedAt: at } : {}),
  });

  const historyKind: HistoryEventKind = 'edited';
  batch.set(doc(collection(keyRef, 'history')), {
    kind: historyKind,
    locale: input.locale,
    before: plan.before,
    after: plan.after,
    status: plan.status,
    at,
    by: input.uid,
  });

  batch.update(doc(db, 'projects', input.projectId), {
    draftDirty: true,
    updatedAt: at,
  });

  await batch.commit();
  return plan;
}

export interface CellEditVariables {
  keyId: string;
  locale: string;
  text: string;
  /**
   * The row as the grid holds it. Passed in rather than read from the cache so
   * the transition is computed from what the user was looking at, and so the
   * optimistic update cannot feed its own output back into `editSource`.
   */
  state: KeyState;
}

export interface CellEditContext {
  projectId: string;
  sourceLocale: string;
  uid: string;
}

/**
 * A cell edit, applied to the cache before the network and reconciled after it.
 *
 * The optimistic write is the same {@link planCellEdit} the server write uses,
 * so the chip the user sees the instant they press Enter is the status the
 * shared module actually decided — not a guess the two could disagree about.
 */
export function useCellEdit(
  db: Firestore,
  context: CellEditContext,
): UseMutationResult<
  CellEditPlan,
  Error,
  CellEditVariables,
  { previous: KeyRecord[] | undefined }
> {
  const queryClient = useQueryClient();
  const cacheKey = keysQueryKey(context.projectId);

  return useMutation({
    mutationFn: (variables: CellEditVariables) =>
      writeCellEdit(db, {
        projectId: context.projectId,
        keyId: variables.keyId,
        state: variables.state,
        locale: variables.locale,
        sourceLocale: context.sourceLocale,
        text: variables.text,
        uid: context.uid,
      }),
    onMutate: (variables) => {
      const previous = queryClient.getQueryData<KeyRecord[]>(cacheKey);
      const plan = planCellEdit({
        state: variables.state,
        locale: variables.locale,
        sourceLocale: context.sourceLocale,
        text: variables.text,
      });
      if (plan.changed && previous !== undefined) {
        queryClient.setQueryData<KeyRecord[]>(
          cacheKey,
          previous.map((record) =>
            record.id === variables.keyId
              ? {
                  ...record,
                  translations: plan.next.translations,
                  status: plan.next.status,
                  dirty: true,
                }
              : record,
          ),
        );
      }
      return { previous };
    },
    onError: (_error, _variables, onMutateResult) => {
      if (onMutateResult?.previous !== undefined) {
        queryClient.setQueryData<KeyRecord[]>(cacheKey, onMutateResult.previous);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: cacheKey });
    },
  });
}

/**
 * The project-document query keys the shell owns.
 *
 * They are literals here rather than an import because `project/ProjectShell.tsx`
 * declares them inline and this file may not edit it. A create or a delete moves
 * `keyCount` and `draftDirty`, so the shell's header would otherwise keep showing
 * the numbers from before the write.
 */
function projectQueryKeys(projectId: string): readonly unknown[][] {
  return [
    ['project', projectId],
    ['unpublished-count', projectId],
  ];
}

/**
 * Firestore commits at most 500 writes per batch, so every bulk action here
 * chunks by the number of WRITES it makes, not by the number of keys it touches.
 */
export const MAX_BATCH_WRITES = 500;

/** A key update plus its history entry: the two writes every touched key costs. */
const WRITES_PER_KEY = 2;

/**
 * One write, because tagging records no history entry.
 *
 * That is not an oversight and it is not a saving: `writeKeyDetails` already writes history only
 * for a TRANSLATION change, so a description, a type or a tag moving has never produced an audit
 * row in this panel. Bulk tagging follows the rule the single-key path set rather than inventing a
 * second one, and the arithmetic below then says 500 keys per batch instead of 250.
 */
const WRITES_PER_TAGGED_KEY = 1;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** True when two status maps say exactly the same thing about the same locales. */
function sameStatus(
  a: Record<string, TranslationStatus>,
  b: Record<string, TranslationStatus>,
): boolean {
  const localesA = Object.keys(a);
  if (localesA.length !== Object.keys(b).length) return false;
  return localesA.every((locale) => a[locale] === b[locale]);
}

/**
 * Whether a write changes what the published bundle would carry.
 *
 * NOT a text comparison, and the difference is a bug this replaced. Reviewing a
 * cell whose status is `empty` leaves its TEXT untouched and still changes what
 * ships -- the string starts being written into its locale file, because
 * `shipsTranslation` turns on. Comparing only the strings called that "no
 * change" and left the key clean; the integration suite caught it on
 * 2026-09-11, reviewing 251 keys whose Turkish was stored `empty`.
 *
 * So the comparison is over the SHIPPED PROJECTION: for each locale, the string
 * that would reach a bundle, or nothing. `shipsTranslation` lives in
 * `@locapush/shared` precisely so this and the publisher cannot answer it
 * differently again.
 *
 * The source locale needs no special case here: `markReviewed` skips a `source`
 * status outright, so a source cell is identical on both sides and contributes
 * nothing either way.
 */
function sameShippedStrings(
  before: { translations: Record<string, string>; status: Record<string, TranslationStatus> },
  after: { translations: Record<string, string>; status: Record<string, TranslationStatus> },
): boolean {
  const locales = new Set([
    ...Object.keys(before.translations),
    ...Object.keys(after.translations),
    ...Object.keys(before.status),
    ...Object.keys(after.status),
  ]);
  for (const locale of locales) {
    const shippedBefore = shipsTranslation(before.status[locale], before.translations[locale])
      ? before.translations[locale]
      : undefined;
    const shippedAfter = shipsTranslation(after.status[locale], after.translations[locale])
      ? after.translations[locale]
      : undefined;
    if (shippedBefore !== shippedAfter) return false;
  }
  return true;
}

/**
 * A key name the project already holds.
 *
 * Its own class rather than a plain `Error` because the new-key row has to name
 * the clash in its message, and because the pre-flight check against the loaded
 * keys and the transaction must produce the same failure.
 */
export class DuplicateKeyError extends Error {
  readonly keyName: string;

  constructor(keyName: string) {
    super(`A key named ${keyName} already exists in this project.`);
    this.name = 'DuplicateKeyError';
    this.keyName = keyName;
  }
}

/**
 * The placeholders a new key declares: every `{name}` its source interpolates, once, in the order
 * they first appear, typed `string` -- exactly the list the key drawer shows for a source nobody
 * has declared anything on (`shownPlaceholders`), so a key created here and a key opened and saved
 * in the drawer agree. A type other than `string` is still declared by hand in the drawer.
 */
export function placeholdersFromSource(sourceText: string): Placeholder[] {
  return extractPlaceholders(sourceText).map((name) => ({ name, type: 'string' }));
}

/**
 * The placeholders a key declares after its source changed to `sourceText` (item 5a, the import
 * path): every declared entry is kept as declared -- a hand-set type, or a name only a translation
 * uses, is a person's decision an import has no business undoing -- and every `{name}` the new
 * source interpolates that is not declared yet is appended, typed `string`. The same merge the key
 * drawer shows (`shownPlaceholders`), so what an import stores is what the drawer was showing.
 */
export function mergePlaceholders(
  declared: readonly Placeholder[],
  sourceText: string,
): Placeholder[] {
  const merged = [...declared];
  for (const entry of placeholdersFromSource(sourceText)) {
    if (!merged.some((existing) => existing.name === entry.name)) merged.push(entry);
  }
  return merged;
}

export interface CreateKeyInput {
  projectId: string;
  /** The key name, which is also the document id. */
  name: string;
  description: string;
  /** Tags typed in the create row. Empty is the ordinary case. */
  tags: readonly string[];
  sourceText: string;
  sourceLocale: string;
  /** The project's target locales. */
  locales: readonly string[];
  uid: string;
}

/**
 * One new key, in a transaction that refuses to overwrite.
 *
 * The document id IS the key name, so a plain `set` would silently replace a key
 * somebody else created a second earlier, losing every translation on it. The
 * transaction reads the document first and aborts if it exists, which is the only
 * form of "create, do not overwrite" the Web SDK offers.
 *
 * The status map comes from `createKeyState`: an explicit `empty` hole per target
 * locale, so a missing translation is a recorded state rather than an absent
 * field. Nothing here assembles it by hand.
 */
export async function writeCreateKey(db: Firestore, input: CreateKeyInput): Promise<void> {
  const state = createKeyState({
    sourceLocale: input.sourceLocale,
    locales: input.locales,
    sourceText: input.sourceText,
  });

  await runTransaction(db, async (transaction) => {
    const keyRef = doc(db, 'projects', input.projectId, 'keys', input.name);
    const existing = await transaction.get(keyRef);
    if (existing.exists()) throw new DuplicateKeyError(input.name);

    const at = serverTimestamp();
    const document: Omit<KeyDoc, 'sourceUpdatedAt' | 'updatedAt'> = {
      name: input.name,
      namespace: namespaceOf(input.name),
      description: input.description,
      // A create may carry tags now. It still writes a plain array and never `arrayUnion`: this is
      // a `set` on a document the transaction has just proved does not exist, so there is nothing
      // to union with.
      tags: [...input.tags],
      // The type comes from the source string itself, through the one shared inference every
      // key-creating path calls -- an import creates keys too, and detecting a plural in one lane
      // and not the other is what produces bug reports nobody can reproduce (backlog, A4).
      type: inferKeyType(input.sourceText),
      // Derived from the source, the way the drawer derives them. This stored `[]` for every key
      // until lane G (DECISIONS M0 #9): the drawer showed `{name}` but the document never held it.
      placeholders: placeholdersFromSource(input.sourceText),
      translations: state.translations,
      status: state.status,
      dirty: true,
      updatedBy: input.uid,
    };
    transaction.set(keyRef, { ...document, sourceUpdatedAt: at, updatedAt: at });

    // A creation belongs to no single locale, so `locale` is omitted rather than
    // filled with the source locale -- see the field's own doc comment.
    const history: Omit<KeyHistoryDoc, 'at'> = {
      kind: 'created',
      before: '',
      after: input.sourceText,
      status: 'source',
      by: input.uid,
    };
    transaction.set(doc(collection(keyRef, 'history')), { ...history, at });

    transaction.update(doc(db, 'projects', input.projectId), {
      keyCount: increment(1),
      draftDirty: true,
      updatedAt: at,
    });
  });
}

export interface CreateKeyVariables {
  name: string;
  description: string;
  tags: readonly string[];
  sourceText: string;
}

export function useCreateKey(
  db: Firestore,
  context: {
    projectId: string;
    sourceLocale: string;
    locales: readonly string[];
    uid: string;
  },
): UseMutationResult<void, Error, CreateKeyVariables> {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (variables: CreateKeyVariables) =>
      writeCreateKey(db, {
        projectId: context.projectId,
        name: variables.name,
        description: variables.description,
        tags: variables.tags,
        sourceText: variables.sourceText,
        sourceLocale: context.sourceLocale,
        locales: context.locales,
        uid: context.uid,
      }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: keysQueryKey(context.projectId) });
      for (const key of projectQueryKeys(context.projectId)) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });
}

/** The drawer shows a recent tail, not the whole audit log. */
export const HISTORY_LIMIT = 20;

/** One history entry, with its document id and a timestamp that may not have resolved yet. */
export type HistoryEntry = { id: string } & Omit<KeyHistoryDoc, 'at'> & {
    at?: LocapushTimestamp;
  };

function asTimestamp(value: unknown): LocapushTimestamp | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.seconds !== 'number' || typeof raw.nanoseconds !== 'number') return undefined;
  return { seconds: raw.seconds, nanoseconds: raw.nanoseconds };
}

const KNOWN_HISTORY_KINDS: readonly string[] = [
  'created',
  'edited',
  'machine',
  'reviewed',
  'imported',
] satisfies readonly HistoryEventKind[];

/**
 * A history document to an entry, total: an entry nobody recognises is read as an
 * edit rather than dropped, because losing a row of the audit trail is worse than
 * printing it with a duller verb.
 */
export function toHistoryEntry(id: string, data: unknown): HistoryEntry {
  const raw = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const kind = asString(raw.kind);
  const locale = asString(raw.locale);
  const status = asString(raw.status);
  const at = asTimestamp(raw.at);
  const localeCount = raw.localeCount;
  return {
    id,
    kind: KNOWN_HISTORY_KINDS.includes(kind) ? (kind as HistoryEventKind) : 'edited',
    // Absent, not empty: a key-level event has no locale and must not be given one.
    ...(locale === '' ? {} : { locale }),
    // Absent, not zero. `0` is a real count -- an import that wrote only a description -- and an
    // entry that recorded no count at all must not be read as one, because the drawer tells those
    // two apart (see `KeyHistoryDoc.localeCount`).
    ...(typeof localeCount === 'number' && Number.isFinite(localeCount) ? { localeCount } : {}),
    before: asString(raw.before),
    after: asString(raw.after),
    status: KNOWN_STATUSES.includes(status) ? (status as TranslationStatus) : 'empty',
    // A `serverTimestamp()` has not resolved on the write that made it, so the
    // field is left off rather than set to undefined.
    ...(at === undefined ? {} : { at }),
    by: asString(raw.by),
  };
}

export function keyHistoryQueryKey(projectId: string, keyId: string): readonly unknown[] {
  return ['key-history', projectId, keyId];
}

/** Newest first and capped, so the drawer's read cost does not grow with the key's age. */
/**
 * The exception to the sort-in-memory rule, on purpose: history is never fully
 * loaded. The newest 20 entries for ONE key are what the drawer shows, and the
 * `limit` is only meaningful if the server does the ordering. A single-field
 * `orderBy` needs no composite index, so this costs no deploy dependency.
 */
export async function fetchKeyHistory(
  db: Firestore,
  projectId: string,
  keyId: string,
): Promise<HistoryEntry[]> {
  const snapshot = await getDocs(
    query(
      collection(db, 'projects', projectId, 'keys', keyId, 'history'),
      orderBy('at', 'desc'),
      limit(HISTORY_LIMIT),
    ),
  );
  return snapshot.docs.map((entry) => toHistoryEntry(entry.id, entry.data()));
}

/** `keyId` is null while the drawer is closed, which is what disables the query. */
export function useKeyHistory(
  db: Firestore,
  projectId: string,
  keyId: string | null,
): UseQueryResult<HistoryEntry[], Error> {
  return useQuery({
    queryKey: keyHistoryQueryKey(projectId, keyId ?? ''),
    queryFn: () => fetchKeyHistory(db, projectId, keyId ?? ''),
    enabled: keyId !== null,
  });
}

/** The parts of a key the drawer edits directly, as they stand before a save. */
export type KeyDetails = Pick<KeyRecord, 'description' | 'tags' | 'type' | 'placeholders'>;

export interface KeyDetailsInput {
  projectId: string;
  keyId: string;
  uid: string;
  /** The row as the drawer opened it, so the transition reads what the user saw. */
  state: KeyState;
  description: string;
  tags: readonly string[];
  type: KeyType;
  placeholders: readonly Placeholder[];
  /**
   * A target-locale string the drawer edited: the plural editor's ICU output.
   * Applied through `editTarget`, so it is that function, not this one, that
   * decides the cell is now reviewed.
   */
  translation?: { locale: string; text: string };
}

/** What the drawer's save actually changed, so a no-op save writes nothing. */
export interface KeyDetailsPlan {
  next: KeyState;
  translationChanged: boolean;
  metadataChanged: boolean;
  /**
   * True when this save changes something the published bundle carries.
   *
   * Which is translations, and only translations — see {@link KeyDoc.dirty} for the rule and the
   * measurement behind it. It is the same boolean as {@link KeyDetailsPlan.translationChanged}
   * today, and it is a separate field because the two answer different questions: one is "did the
   * text move", the other is "is there now something to publish". If the bundle ever carries a
   * key's metadata, this is the one that changes.
   */
  changesPublishedBundle: boolean;
  changed: boolean;
  before: string;
  after: string;
  status: TranslationStatus;
}

export function planKeyDetails(input: KeyDetailsInput, current: KeyDetails): KeyDetailsPlan {
  const locale = input.translation?.locale;
  const before = locale === undefined ? '' : (input.state.translations[locale] ?? '');
  const next =
    input.translation === undefined
      ? input.state
      : editTarget(input.state, { locale: input.translation.locale, text: input.translation.text });
  const after = locale === undefined ? '' : (next.translations[locale] ?? '');
  const status = locale === undefined ? 'empty' : (next.status[locale] ?? 'empty');

  const translationChanged =
    locale !== undefined &&
    (after !== before || next.status[locale] !== input.state.status[locale]);
  const descriptionChanged = input.description !== current.description;
  const otherMetadataChanged =
    input.tags.join('\0') !== current.tags.join('\0') ||
    input.type !== current.type ||
    JSON.stringify(input.placeholders) !== JSON.stringify(current.placeholders);
  const metadataChanged = descriptionChanged || otherMetadataChanged;

  return {
    next,
    translationChanged,
    metadataChanged,
    changesPublishedBundle: translationChanged,
    changed: translationChanged || metadataChanged,
    before,
    after,
    status,
  };
}

/**
 * The drawer's `Save changes`, in one batch.
 *
 * Metadata and the edited plural form move together with the project's
 * `draftDirty` flag for the same reason a cell edit does: they are one fact about
 * this key, and half of it landing is worse than none.
 */
export async function writeKeyDetails(
  db: Firestore,
  input: KeyDetailsInput,
  current: KeyDetails,
): Promise<KeyDetailsPlan> {
  const plan = planKeyDetails(input, current);
  if (!plan.changed) return plan;

  const batch = writeBatch(db);
  const keyRef = doc(db, 'projects', input.projectId, 'keys', input.keyId);
  const at = serverTimestamp();

  batch.update(keyRef, {
    description: input.description,
    tags: [...input.tags],
    type: input.type,
    placeholders: [...input.placeholders],
    ...(plan.translationChanged
      ? { translations: plan.next.translations, status: plan.next.status }
      : {}),
    // ONLY a translation change dirties a key. `dirty` is the unit of the panel's "23 unpublished
    // changes" -- a `count()` over `dirty == true` that a publish clears -- so setting it for a
    // change no publish carries would put this key into a count only a publish takes it out of.
    // Description, tags, type and placeholders are all absent from `LocaleBundle`, which carries
    // `v`, `locale`, `dir` and `strings` and nothing else, so none of them belongs here. See
    // `KeyDoc.dirty`.
    ...(plan.changesPublishedBundle ? { dirty: true } : {}),
    updatedAt: at,
    updatedBy: input.uid,
  });

  if (plan.translationChanged && input.translation !== undefined) {
    const history: Omit<KeyHistoryDoc, 'at'> = {
      kind: 'edited',
      locale: input.translation.locale,
      before: plan.before,
      after: plan.after,
      status: plan.status,
      by: input.uid,
    };
    batch.set(doc(collection(keyRef, 'history')), { ...history, at });
  }

  // The same rule one level up: `draftDirty` answers "is there anything to publish", and metadata
  // is not. `updatedAt` moves either way, because the project did change.
  batch.update(doc(db, 'projects', input.projectId), {
    ...(plan.changesPublishedBundle ? { draftDirty: true } : {}),
    updatedAt: at,
  });
  await batch.commit();
  return plan;
}

export interface MarkKeysReviewedInput {
  projectId: string;
  uid: string;
  /** The rows as the screen holds them; the transition is computed from these. */
  keys: readonly KeyRecord[];
  /** The locales review is being asserted over: the visible targets. */
  locales: readonly string[];
}

/**
 * `Mark reviewed`, for one key from the drawer or hundreds from the bulk bar.
 *
 * `markReviewed` is the only thing that may call a string reviewed, and it is the
 * only thing called here: an empty cell stays a hole rather than being reviewed
 * into existence, which is why a key whose visible targets are all empty reports
 * as unchanged and costs no write.
 *
 * WHETHER THE WRITE ALSO DIRTIES THE KEY IS A SECOND QUESTION, and the two are
 * not the same one. A status change is a real edit and is always written; a
 * `dirty` flag means "the published bundle would carry something else now", and
 * `machine -> reviewed` ships byte-identical files, because `shipsString` only
 * asks whether a status is `empty` or a misplaced `source`. So the usual review
 * moves a status and dirties nothing.
 *
 * THE CASE THAT DOES DIRTY, found by probing rather than by reading, which is
 * why "mark reviewed never dirties" was rejected: a whitespace-only string is
 * BLANKED and re-typed `empty` by `markReviewed` — and an `empty` cell is
 * dropped from its locale bundle, so that key starts falling back to the source
 * locale. That is a visible change to what ships. Hence the test is the same one
 * `writeKeyDetails` asks through `changesPublishedBundle`: did the TRANSLATIONS
 * actually change. Product owner's ruling, 2026-09-11.
 *
 * What it costs, accepted with the ruling: the `ReleaseDoc.coverage` snapshot a
 * publish would have recorded for a status-only review. Every in-project screen
 * computes coverage live.
 *
 * Returns the number of keys that actually changed; {@link writeMarkReviewedCounted} also returns
 * the cells.
 */
export async function writeMarkReviewed(
  db: Firestore,
  input: MarkKeysReviewedInput,
): Promise<number> {
  return (await writeMarkReviewedCounted(db, input)).keys;
}

/** What one `Mark reviewed` write moved: the keys it wrote, and the cells it made `reviewed`. */
export interface MarkReviewedCounts {
  /** Keys whose status map changed (what {@link writeMarkReviewed} returns). */
  keys: number;
  /**
   * Cells that were not `reviewed` and are now: one per (key, locale). A whitespace-only cell that
   * is blanked to `empty`, or one already `reviewed`, is not counted. The "% reviewed" metric's
   * unit (ruling 2026-11-09): several languages reviewed at once count every cell.
   */
  cells: number;
}

/** Cells that moved to `reviewed` between two states, over the asserted locales. */
export function countReviewedCells(
  before: KeyState,
  after: KeyState,
  locales: readonly string[],
): number {
  return [...new Set(locales)].filter(
    (locale) => before.status[locale] !== 'reviewed' && after.status[locale] === 'reviewed',
  ).length;
}

/** {@link writeMarkReviewed}, reporting the cells it reviewed as well as the keys it wrote. */
export async function writeMarkReviewedCounted(
  db: Firestore,
  input: MarkKeysReviewedInput,
): Promise<MarkReviewedCounts> {
  const planned = input.keys
    .map((record) => {
      const next = markReviewed(record, { locales: input.locales });
      return {
        record,
        next,
        changesPublishedBundle: !sameShippedStrings(record, next),
      };
    })
    // A STATUS comparison, deliberately: this decides whether the document is
    // written at all, and a status change is a real edit even when it ships no
    // bytes. `changesPublishedBundle` decides only whether that write also sets
    // `dirty`.
    .filter((entry) => !sameStatus(entry.record.status, entry.next.status));
  if (planned.length === 0) return { keys: 0, cells: 0 };
  const publishable = planned.some((entry) => entry.changesPublishedBundle);

  const perBatch = Math.floor(MAX_BATCH_WRITES / WRITES_PER_KEY);
  for (const group of chunk(planned, perBatch)) {
    const batch = writeBatch(db);
    const at = serverTimestamp();
    for (const { record, next, changesPublishedBundle } of group) {
      const keyRef = doc(db, 'projects', input.projectId, 'keys', record.id);
      batch.update(keyRef, {
        translations: next.translations,
        status: next.status,
        // Left ALONE when nothing shippable moved, not set to `false`: a key
        // that was already dirty for an earlier edit stays dirty, and only a
        // publish clears a flag.
        ...(changesPublishedBundle ? { dirty: true } : {}),
        updatedAt: at,
        updatedBy: input.uid,
      });
      // One entry per key, not per locale: review was asserted over the visible
      // locales in one gesture, and 55 rows of history for one click bury the trail.
      const history: Omit<KeyHistoryDoc, 'at'> = {
        kind: 'reviewed',
        ...(input.locales.length === 1 && input.locales[0] !== undefined
          ? { locale: input.locales[0] }
          : {}),
        before: '',
        after: '',
        status: 'reviewed',
        by: input.uid,
      };
      batch.set(doc(collection(keyRef, 'history')), { ...history, at });
    }
    await batch.commit();
  }

  const projectBatch = writeBatch(db);
  projectBatch.update(doc(db, 'projects', input.projectId), {
    // The same rule one level up, as in `writeKeyDetails`: `draftDirty` answers
    // "is there anything to publish", so a review that moved only statuses does
    // not raise it. `updatedAt` moves either way, because the project did change.
    ...(publishable ? { draftDirty: true } : {}),
    updatedAt: serverTimestamp(),
  });
  await projectBatch.commit();

  const cells = planned.reduce(
    (sum, entry) => sum + countReviewedCells(entry.record, entry.next, input.locales),
    0,
  );
  return { keys: planned.length, cells };
}

export interface AddTagInput {
  projectId: string;
  uid: string;
  /** The rows as the screen holds them, which is what decides who needs a write. */
  keys: readonly KeyRecord[];
  tag: string;
}

/**
 * Put one tag on every selected key that does not already carry it.
 *
 * WHY `arrayUnion` AND NOT `[...record.tags, tag]`. The drawer replaces the whole array, because
 * the drawer can also REMOVE a tag and the array it holds is the user's whole answer. This cannot
 * remove anything, so it can say the smaller, exact thing — "add this element" — and the server
 * merges it. The difference is not style: a bulk run over 500 keys is a wide window, and a
 * read-modify-write would drop a tag somebody added in the drawer while the batches were
 * committing. `arrayUnion` also makes the operation idempotent at the server, so the local
 * already-tagged filter below is an optimisation rather than the thing that keeps tags unique.
 *
 * NOTHING HERE DIRTIES ANYTHING, and that is the product owner's rule of 2026-09-10, not a
 * shortcut: `tags` is absent from `LocaleBundle`, so no publish carries this change and marking a
 * key dirty would put it in a count only a publish takes out. `updatedAt` moves, because the key
 * did change. See {@link KeyDoc.dirty}.
 *
 * Returns the number of keys that actually needed the tag.
 */
export async function writeAddTag(db: Firestore, input: AddTagInput): Promise<number> {
  const tag = input.tag.trim();
  if (tag === '') return 0;

  const planned = input.keys.filter((record) => !record.tags.includes(tag));
  if (planned.length === 0) return 0;

  const perBatch = Math.floor(MAX_BATCH_WRITES / WRITES_PER_TAGGED_KEY);
  for (const group of chunk(planned, perBatch)) {
    const batch = writeBatch(db);
    const at = serverTimestamp();
    for (const record of group) {
      batch.update(doc(db, 'projects', input.projectId, 'keys', record.id), {
        tags: arrayUnion(tag),
        updatedAt: at,
        updatedBy: input.uid,
      });
    }
    await batch.commit();
  }

  // `updatedAt` only. `draftDirty` answers "is there anything to publish", and a tag is not —
  // the same rule `writeKeyDetails` and `writeMarkReviewed` apply one level up.
  const projectBatch = writeBatch(db);
  projectBatch.update(doc(db, 'projects', input.projectId), { updatedAt: serverTimestamp() });
  await projectBatch.commit();

  return planned.length;
}

export interface EnqueueMachineTranslationInput {
  projectId: string;
  keys: readonly KeyRecord[];
  sourceLocale: string;
  /**
   * The engines these cells would be offered to, in order — the project's chain,
   * or the single engine a bulk action overrode it with.
   *
   * REQUIRED, not optional with a default. It exists so the plan can say how many
   * of its own cells the chosen chain cannot take, and an optional chain would
   * let a caller forget it and get a confident `0` — which is the fail-open
   * answer to the one question the product owner asked the UI to answer out loud.
   */
  chain: readonly MtProvider[];
  /** True for the outdated filter's `Re-run machine translation`. */
  includeOutdated?: boolean;
}

/** What was queued, so the confirmation can say it in the design's own units. */
export interface EnqueueResult {
  cells: number;
  keys: number;
  locales: number;
}

/** The plan, plus what the chain will not be able to do with it. */
export interface MachineTranslationPlan extends EnqueueResult {
  cellList: readonly { keyId: string; locale: string; reason: MtQueueReason }[];
  /**
   * How many of `cells` no engine in the chain can take — counted on the KEY
   * TYPE rule alone, which is the only half of routing that is knowable in a
   * browser.
   *
   * A SUBSET OF `cells`, NOT A SEPARATE LIST, and they are still sent. The panel
   * is predicting, not deciding: it cannot see credentials or an engine's locale
   * catalogue, so the worker remains the authority and an unroutable cell gets a
   * terminal state there with the whole reason on it. What the panel CAN say is
   * the half that no credential and no network call can change — a text
   * translation API cannot invent plural forms — and saying it before the button
   * is pressed is the product owner's first ruling of 2026-09-11.
   */
  unroutableCells: number;
  /** Each distinct reason, in the order first met; the bar prints them. */
  unroutableReasons: readonly string[];
}

/**
 * Work out which cells machine translation is owed, and write NOTHING.
 *
 * The panel cannot queue this work itself. `firestore.rules` denies every
 * client write to `mtQueue` because the queue is the server's — measured
 * against the emulator, a member's write comes back
 * `403 false for 'create'`. And the agreed design says the same thing from the
 * other direction: a bulk translate goes through a callable Function, not by
 * touching 500 documents from a browser to bait the Firestore trigger.
 *
 * So this is the pure half, and it is the half worth keeping: the payload M3's
 * callable will receive. Which cells are owed is
 * `localesNeedingMachineTranslation`'s decision; the queue document id stays
 * `${keyId}:${locale}` so a second request collapses onto the one already in
 * flight instead of paying for the same cell twice.
 */
export function planMachineTranslation(
  input: EnqueueMachineTranslationInput,
): MachineTranslationPlan {
  const cells: { keyId: string; locale: string; reason: MtQueueReason }[] = [];
  let unroutableCells = 0;
  const unroutableReasons: string[] = [];
  /**
   * One capability answer per (locale, key type), not per cell.
   *
   * The answer is the same for every cell of the same shape — that is the whole
   * design of `MtCapabilityQuery`, which deliberately excludes anything that
   * varies per string — and a 5,000-key selection across 55 locales would
   * otherwise ask the same question a quarter of a million times per render.
   */
  const verdicts = new Map<string, string | undefined>();
  const refusalFor = (locale: string, type: KeyType): string | undefined => {
    const cacheKey = `${locale}\0${type}`;
    if (verdicts.has(cacheKey)) return verdicts.get(cacheKey);
    const verdict = chainKeyTypeCapability(input.chain, {
      sourceLocale: input.sourceLocale,
      targetLocale: locale,
      type,
    });
    // THE SAME FUNCTION THE WORKER ROUTES WITH. Not a copy of the plural rule,
    // and not a hardcoded "claude can do plurals" — `chainKeyTypeCapability`
    // calls `engineKeyTypeCapability`, which is what every provider's
    // `capabilities` calls first. See `packages/shared/src/mt-provider.ts`.
    const refusal = verdict.can ? undefined : verdict.reason;
    verdicts.set(cacheKey, refusal);
    return refusal;
  };

  for (const record of input.keys) {
    const needed = localesNeedingMachineTranslation(record, {
      sourceLocale: input.sourceLocale,
      ...(input.includeOutdated === undefined ? {} : { includeOutdated: input.includeOutdated }),
    });
    for (const locale of needed) {
      cells.push({
        keyId: record.id,
        locale,
        // The reason is the cell's own state, so the worker knows whether it is
        // filling a hole or replacing a translation the source has outgrown.
        reason: record.status[locale] === 'outdated' ? 'outdated' : 'empty',
      });
      const refusal = refusalFor(locale, record.type);
      if (refusal === undefined) continue;
      unroutableCells += 1;
      if (!unroutableReasons.includes(refusal)) unroutableReasons.push(refusal);
    }
  }
  if (cells.length === 0) {
    return {
      cells: 0,
      keys: 0,
      locales: 0,
      cellList: [],
      unroutableCells: 0,
      unroutableReasons: [],
    };
  }

  return {
    cells: cells.length,
    keys: new Set(cells.map((cell) => cell.keyId)).size,
    locales: new Set(cells.map((cell) => cell.locale)).size,
    cellList: cells,
    unroutableCells,
    unroutableReasons,
  };
}

/** The three numbers the delete confirm dialog prints, all read off the selection. */
export interface DeletionSummary {
  keys: number;
  translations: number;
  locales: number;
  reviewed: number;
}

/**
 * Counts target translations, never the source string: the dialog says "165
 * translations across 55 locales" about work that would be lost, and a key's own
 * source text is the key, not a translation of it.
 */
export function deletionSummary(keys: readonly KeyRecord[], sourceLocale: string): DeletionSummary {
  const locales = new Set<string>();
  let translations = 0;
  let reviewed = 0;
  for (const record of keys) {
    for (const [locale, status] of Object.entries(record.status)) {
      if (locale === sourceLocale || status === 'source') continue;
      locales.add(locale);
      translations += 1;
      if (status === 'reviewed') reviewed += 1;
    }
  }
  return { keys: keys.length, translations, locales: locales.size, reviewed };
}

export interface DeleteKeysInput {
  projectId: string;
  keyIds: readonly string[];
}

/**
 * Delete the selected keys and take `keyCount` down with them.
 *
 * `increment(-n)` rather than a computed number: the count is denormalised onto
 * the project so a list of projects need not read every key, and two people
 * deleting at once must not each write the total they happened to read.
 *
 * A client cannot delete a subcollection, so each key's `history` documents
 * outlive their key until a Cloud Function reaps them. Recorded here rather than
 * hidden: nothing reads a history entry whose key is gone.
 */
export async function writeDeleteKeys(db: Firestore, input: DeleteKeysInput): Promise<void> {
  if (input.keyIds.length === 0) return;

  // One write of the batch is spent on the project's `keyCount`.
  for (const group of chunk(input.keyIds, MAX_BATCH_WRITES - 1)) {
    const batch = writeBatch(db);
    for (const keyId of group) {
      batch.delete(doc(db, 'projects', input.projectId, 'keys', keyId));
    }
    batch.update(doc(db, 'projects', input.projectId), {
      keyCount: increment(-group.length),
      draftDirty: true,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  }
}

export interface DeprecateKeysInput {
  projectId: string;
  uid: string;
  keyIds: readonly string[];
  /** True to retire the keys, false to bring them back. */
  deprecated: boolean;
}

/**
 * Mark keys deprecated, or live again (M3: the key sheet never hard-deletes).
 *
 * METADATA, LIKE A TAG: `deprecated` does not reach `LocaleBundle`, so it neither sets `dirty` nor
 * raises `draftDirty` (the rule in {@link KeyDoc.dirty}); `updatedAt` moves because the key did
 * change. No history entry, for the reason `writeAddTag` gives: this panel records history for
 * translation changes only. `false` is written as a field delete-free `false`, which reads exactly
 * like an absent field. Returns the number of keys written.
 */
export async function writeDeprecateKeys(
  db: Firestore,
  input: DeprecateKeysInput,
): Promise<number> {
  if (input.keyIds.length === 0) return 0;
  for (const group of chunk(input.keyIds, MAX_BATCH_WRITES)) {
    const batch = writeBatch(db);
    const at = serverTimestamp();
    for (const keyId of group) {
      batch.update(doc(db, 'projects', input.projectId, 'keys', keyId), {
        deprecated: input.deprecated,
        updatedAt: at,
        updatedBy: input.uid,
      });
    }
    await batch.commit();
  }
  return input.keyIds.length;
}

/**
 * Is this key retired (item 3)? Only a stored `true` counts: absent and `false` are live.
 *
 * A deprecated key STILL SHIPS (ruling, item 3): the publisher never reads the field. What
 * the flag changes is what the panel counts, lists, translates and exports BY DEFAULT.
 */
export function isDeprecatedKey(record: { deprecated?: boolean | undefined }): boolean {
  return record.deprecated === true;
}

/** The keys that are not deprecated, in their order. */
export function withoutDeprecated<T extends { deprecated?: boolean | undefined }>(
  keys: readonly T[],
): T[] {
  return keys.filter((record) => !isDeprecatedKey(record));
}

export type BulkAction =
  | { action: 'mark-reviewed'; keys: readonly KeyRecord[] }
  | { action: 'add-tag'; keys: readonly KeyRecord[]; tag: string }
  | { action: 'delete'; keyIds: readonly string[] };

/** What the bulk bar reports back after a run, in the design's units. */
export type BulkOutcome =
  | { action: 'mark-reviewed'; keys: number; cells: number }
  // The tag travels back out with the count, so the bar can name what it put on
  // them. It is the TRIMMED tag the write used, not the raw input.
  | { action: 'add-tag'; keys: number; tag: string }
  | { action: 'delete'; keys: number };

export interface BulkContext {
  projectId: string;
  sourceLocale: string;
  /** The visible target locales: what `Mark reviewed` asserts review over. */
  locales: readonly string[];
  uid: string;
}

/**
 * Told after a `Mark reviewed` write lands: the keys it changed and the cells it made `reviewed`
 * (`writeMarkReviewedCounted`), and the locales it asserted review over. The v2 data layer passes
 * one to record the "% reviewed" metric (DECISIONS M6 lane D #8, M7 fixes #2, the product rulings
 * 2026-11-09); the old UI passes none, so its behaviour is unchanged.
 */
export type OnKeysReviewed = (reviewed: MarkReviewedCounts, locales: readonly string[]) => void;

/**
 * The bulk bar's local actions behind one mutation, so the bar has one pending flag and one error
 * to show whichever the user pressed. (Machine translation is not here: it is a callable, not a
 * write, and it has its own mutation for the reason `KeysScreen` states.)
 */
export function useBulkKeyAction(
  db: Firestore,
  context: BulkContext,
  onReviewed?: OnKeysReviewed,
): UseMutationResult<BulkOutcome, Error, BulkAction> {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (variables: BulkAction): Promise<BulkOutcome> => {
      if (variables.action === 'mark-reviewed') {
        const { keys, cells } = await writeMarkReviewedCounted(db, {
          projectId: context.projectId,
          uid: context.uid,
          keys: variables.keys,
          locales: context.locales,
        });
        return { action: 'mark-reviewed', keys, cells };
      }
      if (variables.action === 'add-tag') {
        const tag = variables.tag.trim();
        const keys = await writeAddTag(db, {
          projectId: context.projectId,
          uid: context.uid,
          keys: variables.keys,
          tag,
        });
        return { action: 'add-tag', keys, tag };
      }
      await writeDeleteKeys(db, { projectId: context.projectId, keyIds: variables.keyIds });
      return { action: 'delete', keys: variables.keyIds.length };
    },
    onSuccess: (outcome) => {
      if (outcome.action === 'mark-reviewed') {
        onReviewed?.({ keys: outcome.keys, cells: outcome.cells }, context.locales);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: keysQueryKey(context.projectId) });
      for (const key of projectQueryKeys(context.projectId)) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });
}

export interface KeyDetailsVariables {
  keyId: string;
  state: KeyState;
  current: KeyDetails;
  description: string;
  tags: readonly string[];
  type: KeyType;
  placeholders: readonly Placeholder[];
  translation?: { locale: string; text: string };
}

export function useKeyDetailsSave(
  db: Firestore,
  context: { projectId: string; uid: string },
): UseMutationResult<KeyDetailsPlan, Error, KeyDetailsVariables> {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (variables: KeyDetailsVariables) =>
      writeKeyDetails(
        db,
        {
          projectId: context.projectId,
          keyId: variables.keyId,
          uid: context.uid,
          state: variables.state,
          description: variables.description,
          tags: variables.tags,
          type: variables.type,
          placeholders: variables.placeholders,
          ...(variables.translation === undefined ? {} : { translation: variables.translation }),
        },
        variables.current,
      ),
    onSettled: (_data, _error, variables) => {
      void queryClient.invalidateQueries({ queryKey: keysQueryKey(context.projectId) });
      void queryClient.invalidateQueries({
        queryKey: keyHistoryQueryKey(context.projectId, variables.keyId),
      });
      for (const key of projectQueryKeys(context.projectId)) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });
}

/** The drawer's own `Mark reviewed`: one key, the locale the drawer is showing. */
export function useKeyMarkReviewed(
  db: Firestore,
  context: BulkContext,
  onReviewed?: OnKeysReviewed,
): UseMutationResult<number, Error, { keys: readonly KeyRecord[]; locales: readonly string[] }> {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (variables: { keys: readonly KeyRecord[]; locales: readonly string[] }) => {
      const reviewed = await writeMarkReviewedCounted(db, {
        projectId: context.projectId,
        uid: context.uid,
        keys: variables.keys,
        locales: variables.locales,
      });
      // Told here, once the write has landed, and not from `onSuccess`, whose data is the key
      // count the callers' messages use. Telemetry never fails a write that landed.
      try {
        onReviewed?.(reviewed, variables.locales);
      } catch {
        // Ignored on purpose.
      }
      return reviewed.keys;
    },
    onSettled: (_data, _error, variables) => {
      void queryClient.invalidateQueries({ queryKey: keysQueryKey(context.projectId) });
      for (const record of variables.keys) {
        void queryClient.invalidateQueries({
          queryKey: keyHistoryQueryKey(context.projectId, record.id),
        });
      }
      for (const key of projectQueryKeys(context.projectId)) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });
}
