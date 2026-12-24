/**
 * Export ONE real project from production Firestore into a local file the emulator can be seeded
 * from, READ ONLY. Item 8 (docs/DECISIONS.md): measure the Keys page's cold load on the real
 * Cobalt data instead of a synthetic fixture.
 *
 *   gcloud auth application-default login            # once, if ADC is missing
 *   node scripts/exportProjectReadOnly.ts --project __FIREBASE_PROJECT_ID__ [--name Cobalt] [--out <file>]
 *   node scripts/loadProjectExport.ts <file>          # into an EMULATOR (see that file)
 *
 * Node 24 runs this file directly: everything here is erasable TypeScript (no enums, no parameter
 * properties), which is what `--experimental-strip-types`, on by default since Node 23.6, needs.
 * `scripts/tsconfig.json` sets `erasableSyntaxOnly` so tsc refuses anything Node could not strip.
 *
 * READ ONLY, STRUCTURALLY. The export code never sees a Firestore handle that can write:
 *   1. `readOnly(db)` wraps the Admin SDK handle in a Proxy with an ALLOW list of read members
 *      (`get`, `where`, `collection`, `data`, ...). Every other member — `set`, `update`, `delete`,
 *      `create`, `add`, `batch`, `bulkWriter`, `runTransaction`, `recursiveDelete`, `onSnapshot`,
 *      `forEach` (its callback would receive raw snapshots), anything added to the SDK later —
 *      throws `ReadOnlyViolation` before the SDK is called. Every reference, query or snapshot a
 *      read returns, including `snapshot.ref` and `ref.firestore`, comes back wrapped the same way,
 *      so there is no path from a read to an unwrapped handle. `functions/test/export-read-only.test.ts`
 *      tries each write path and asserts it throws.
 *   2. Production needs the explicit flag `--project __FIREBASE_PROJECT_ID__`. With no flag, or any other
 *      project, it refuses — except a `demo-` project with FIRESTORE_EMULATOR_HOST set, which is
 *      how the script is tested against an emulator copy. With the production flag AND an emulator
 *      host in the environment it refuses too, rather than guess which one was meant.
 *   3. The output is a local file under `local-exports/` (gitignored, with a `check:tracked` rule).
 *      Nothing is written anywhere else.
 *
 * WHAT IS EXPORTED. The project document, every key with every field, the members (role only; uid
 * and email pseudonymised), and every release document (the metadata the editor and the topbar
 * read). Not exported: key history, the MT queue, translation runs, Storage bundles. Fields whose
 * name looks like a credential are dropped and their NAMES (never values) listed in the file.
 *
 * WHAT IS PRINTED. Counts only: keys, locales, releases, members. Never key names or strings.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CollectionReference,
  DocumentReference,
  DocumentSnapshot,
  Firestore,
  Query,
  QuerySnapshot,
  Timestamp,
} from 'firebase-admin/firestore';
import { PRODUCTION_PROJECT_ID } from '../packages/shared/src/deployment.ts';

export const PRODUCTION_PROJECT = PRODUCTION_PROJECT_ID;
export const EXPORT_FORMAT = 'tms-project-export/1';

/** Thrown for every member of a wrapped handle that is not on the read allow list. */
export class ReadOnlyViolation extends Error {
  constructor(member: string) {
    super(`read-only Firestore handle: "${member}" is not a read and is refused`);
    this.name = 'ReadOnlyViolation';
  }
}

/**
 * The members a wrapped handle exposes. Reads and pure reference arithmetic only. A member not
 * listed throws, so a write method the SDK adds tomorrow is refused by default.
 */
const READ_MEMBERS: ReadonlySet<string> = new Set([
  // Firestore
  'collection',
  'doc',
  'collectionGroup',
  'getAll',
  'listCollections',
  // DocumentReference / CollectionReference / Query
  'id',
  'path',
  'parent',
  'firestore',
  'get',
  'listDocuments',
  'where',
  'orderBy',
  'limit',
  'limitToLast',
  'offset',
  'startAt',
  'startAfter',
  'endAt',
  'endBefore',
  'select',
  'isEqual',
  // DocumentSnapshot / QuerySnapshot. Not `count`/`aggregate`: firebase-admin does not export the
  // AggregateQuery class at run time, so its result could not be recognised and wrapped.
  'ref',
  'exists',
  'data',
  'docs',
  'size',
  'empty',
  'readTime',
  'createTime',
  'updateTime',
  'query',
  // What `await`, `console.log` and test matchers probe on any object.
  'then',
  'constructor',
  'toJSON',
  'asymmetricMatch',
  '$$typeof',
  'nodeType',
]);

const WRAPPED = [
  Firestore,
  DocumentReference,
  CollectionReference,
  Query,
  DocumentSnapshot,
  QuerySnapshot,
];

function isWrappable(value: unknown): value is object {
  return (
    typeof value === 'object' &&
    value !== null &&
    WRAPPED.some((kind) => value instanceof (kind as unknown as abstract new () => object))
  );
}

/** Wrap whatever a read returned: SDK objects, arrays of them, and promises of either. */
function wrapResult(value: unknown): unknown {
  if (value instanceof Promise) return value.then(wrapResult);
  if (Array.isArray(value)) return value.map(wrapResult);
  if (isWrappable(value)) return readOnlyObject(value);
  return value;
}

function readOnlyObject<T extends object>(target: T): T {
  return new Proxy(target, {
    get(inner, member, receiver) {
      if (typeof member === 'symbol') return Reflect.get(inner, member, receiver) as unknown;
      if (!READ_MEMBERS.has(member)) throw new ReadOnlyViolation(member);
      // Read on the REAL object, so the SDK's own getters and private fields work.
      const value = Reflect.get(inner, member, inner) as unknown;
      if (typeof value !== 'function') return wrapResult(value);
      return (...args: unknown[]) =>
        wrapResult((value as (...a: unknown[]) => unknown).apply(inner, args));
    },
    set(_inner, member) {
      throw new ReadOnlyViolation(`assign ${String(member)}`);
    },
    defineProperty(_inner, member) {
      throw new ReadOnlyViolation(`define ${String(member)}`);
    },
    deleteProperty(_inner, member) {
      throw new ReadOnlyViolation(`delete ${String(member)}`);
    },
  });
}

/** A Firestore handle on which only reads can be called. */
export function readOnly(db: Firestore): Firestore {
  return readOnlyObject(db);
}

// ------------------------------------------------------------------------------------------------
// Serialisation: Firestore values to JSON and back.

/** How a Firestore Timestamp is written to the export file. */
export interface EncodedTimestamp {
  $timestamp: { seconds: number; nanoseconds: number };
}

export function encodeValue(value: unknown, path: string): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
      throw new Error(`cannot export the value at ${path}`);
    }
    return value;
  }
  if (value instanceof Timestamp) {
    return { $timestamp: { seconds: value.seconds, nanoseconds: value.nanoseconds } };
  }
  if (Array.isArray(value))
    return value.map((item, i) => encodeValue(item, `${path}[${String(i)}]`));
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) {
    // A GeoPoint, a reference, bytes: nothing Locapush stores. Refuse rather than flatten silently.
    throw new Error(`cannot export the value at ${path}: unsupported type`);
  }
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, encodeValue(v, `${path}.${k}`)]),
  );
}

export function decodeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(decodeValue);
  const record = value as Record<string, unknown>;
  const ts = record.$timestamp as EncodedTimestamp['$timestamp'] | undefined;
  if (ts !== undefined && Object.keys(record).length === 1) {
    return new Timestamp(ts.seconds, ts.nanoseconds);
  }
  return Object.fromEntries(Object.entries(record).map(([k, v]) => [k, decodeValue(v)]));
}

// ------------------------------------------------------------------------------------------------
// Pseudonymisation and secret stripping.

/**
 * A field whose NAME says it may hold a credential. Its value is never exported. Not a bare
 * `token`: `mtUsage` counts `inputTokens`/`outputTokens`, which are numbers, not credentials
 * (the first production run dropped all four, measured 2026-11-05).
 */
export const SECRET_FIELD =
  /secret|password|passphrase|credential|api[_-]?key|private[_-]?key|(access|refresh|auth|id|bearer)[_-]?token|^token$/i;
/** Fields holding a person's uid. `system:*` actors are kept as they are. */
const ACTOR_FIELDS = new Set(['updatedBy', 'publishedBy', 'createdBy', 'by', 'uid', 'ownerUid']);

export class Pseudonyms {
  private readonly uids = new Map<string, string>();
  private readonly emails = new Map<string, string>();

  uid(real: string): string {
    if (real.startsWith('system:')) return real;
    let alias = this.uids.get(real);
    if (alias === undefined) {
      alias = `user-${String(this.uids.size + 1).padStart(3, '0')}`;
      this.uids.set(real, alias);
    }
    return alias;
  }

  email(real: string): string {
    let alias = this.emails.get(real);
    if (alias === undefined) {
      alias = `member-${String(this.emails.size + 1).padStart(3, '0')}@example.invalid`;
      this.emails.set(real, alias);
    }
    return alias;
  }

  knowsUid(value: string): boolean {
    return this.uids.has(value);
  }
}

/**
 * Pseudonymise people and drop credential-shaped fields, everywhere EXCEPT inside `translations`,
 * which is the product's own text and is exported verbatim.
 */
export function scrub(
  data: Record<string, unknown>,
  names: Pseudonyms,
  stripped: Set<string>,
  path = '',
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(data)) {
    const here = path === '' ? field : `${path}.${field}`;
    if (SECRET_FIELD.test(field)) {
      stripped.add(here);
      continue;
    }
    if (field === 'translations') {
      out[field] = value;
    } else if (field === 'email' && typeof value === 'string') {
      out[field] = names.email(value);
    } else if (ACTOR_FIELDS.has(field) && typeof value === 'string') {
      out[field] = names.uid(value);
    } else if (field === 'memberUids' && Array.isArray(value)) {
      out[field] = (value as unknown[]).map((uid) =>
        typeof uid === 'string' ? names.uid(uid) : uid,
      );
    } else if (typeof value === 'string' && names.knowsUid(value)) {
      out[field] = names.uid(value);
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const isTimestamp = '$timestamp' in value;
      out[field] = isTimestamp
        ? value
        : scrub(value as Record<string, unknown>, names, stripped, here);
    } else {
      out[field] = value;
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// The export.

export interface ExportedDoc {
  id: string;
  data: Record<string, unknown>;
}

export interface ProjectExport {
  format: typeof EXPORT_FORMAT;
  exportedAt: string;
  source: { gcpProject: string; projectId: string };
  project: Record<string, unknown>;
  members: ExportedDoc[];
  keys: ExportedDoc[];
  releases: ExportedDoc[];
  counts: { keys: number; locales: number; releases: number; members: number };
  /** Names of fields dropped as credential-shaped. Never their values. */
  strippedFields: string[];
}

export class ExportRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExportRefused';
  }
}

/** Find the one project whose name matches `name` (case-insensitive). Reads names only. */
export async function findProjectId(db: Firestore, name: string): Promise<string> {
  const all = await db.collection('projects').select('name').get();
  const wanted = name.trim().toLowerCase();
  const matches = all.docs.filter(
    (doc) =>
      String(doc.get('name') ?? '')
        .trim()
        .toLowerCase() === wanted,
  );
  if (matches.length !== 1) {
    throw new ExportRefused(
      `expected exactly one project named "${name}", found ${String(matches.length)} ` +
        `among ${String(all.size)} projects. Pass --project-id to choose one.`,
    );
  }
  return (matches[0] as (typeof matches)[number]).id;
}

function encodeDocs(
  docs: readonly { id: string; data: () => Record<string, unknown> }[],
  label: string,
): ExportedDoc[] {
  return docs.map((doc) => ({
    id: doc.id,
    data: encodeValue(doc.data(), `${label}/${doc.id}`) as Record<string, unknown>,
  }));
}

/**
 * Read one project into a {@link ProjectExport}. `db` should already be {@link readOnly}; this
 * function wraps it again regardless, so a caller cannot hand it a writable handle by mistake.
 */
export async function exportProject(
  handle: Firestore,
  options: { projectId: string; gcpProject: string; now: Date },
): Promise<ProjectExport> {
  const db = readOnly(handle);
  const projectRef = db.collection('projects').doc(options.projectId);
  const projectSnap = await projectRef.get();
  if (!projectSnap.exists) throw new ExportRefused(`projects/${options.projectId} does not exist`);
  const [members, keys, releases] = await Promise.all([
    projectRef.collection('members').get(),
    projectRef.collection('keys').get(),
    projectRef.collection('releases').get(),
  ]);

  const names = new Pseudonyms();
  const stripped = new Set<string>();
  const projectData = encodeValue(projectSnap.data(), 'project') as Record<string, unknown>;
  // Register every member uid first, so a uid in any other field is recognised.
  for (const uid of (projectData.memberUids as string[] | undefined) ?? []) names.uid(uid);
  for (const doc of members.docs) names.uid(doc.id);

  const project = scrub(projectData, names, stripped, 'project');
  const memberDocs = encodeDocs(members.docs, 'members').map((doc) => ({
    id: names.uid(doc.id),
    data: scrub(doc.data, names, stripped, 'members'),
  }));
  const keyDocs = encodeDocs(keys.docs, 'keys').map((doc) => ({
    id: doc.id,
    data: scrub(doc.data, names, stripped, 'keys'),
  }));
  const releaseDocs = encodeDocs(releases.docs, 'releases').map((doc) => ({
    id: doc.id,
    data: scrub(doc.data, names, stripped, 'releases'),
  }));
  const targets = Array.isArray(project.locales) ? project.locales.length : 0;
  return {
    format: EXPORT_FORMAT,
    exportedAt: options.now.toISOString(),
    source: { gcpProject: options.gcpProject, projectId: options.projectId },
    project,
    members: memberDocs,
    keys: keyDocs,
    releases: releaseDocs,
    counts: {
      keys: keyDocs.length,
      // Source plus targets, the way the brief counts "52 locales".
      locales: targets + 1,
      releases: releaseDocs.length,
      members: memberDocs.length,
    },
    strippedFields: [...stripped].sort(),
  };
}

// ------------------------------------------------------------------------------------------------
// The command line.

export interface CliOptions {
  project: string;
  name: string;
  projectId?: string;
  out?: string;
}

export function parseArgs(argv: readonly string[]): CliOptions {
  const value = (flag: string): string | undefined => {
    const at = argv.indexOf(flag);
    return at === -1 ? undefined : argv[at + 1];
  };
  const project = value('--project');
  if (project === undefined || project === '') {
    throw new ExportRefused(
      `refusing to run without --project. Production is read only with --project ${PRODUCTION_PROJECT}.`,
    );
  }
  const projectId = value('--project-id');
  const out = value('--out');
  return {
    project,
    name: value('--name') ?? 'Cobalt',
    ...(projectId === undefined ? {} : { projectId }),
    ...(out === undefined ? {} : { out }),
  };
}

/** Which Firestore the flags and the environment point at; refuses every ambiguous case. */
export function chooseTarget(
  options: CliOptions,
  env: Readonly<Record<string, string | undefined>>,
): 'production' | 'emulator' {
  const emulator = (env.FIRESTORE_EMULATOR_HOST ?? '') !== '';
  if (options.project === PRODUCTION_PROJECT) {
    if (emulator) {
      throw new ExportRefused(
        'FIRESTORE_EMULATOR_HOST is set and --project names production. Unset one of them.',
      );
    }
    return 'production';
  }
  if (options.project.startsWith('demo-') && emulator) return 'emulator';
  throw new ExportRefused(
    `--project ${options.project} is neither ${PRODUCTION_PROJECT} nor a demo- project on an emulator.`,
  );
}

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const EXPORT_DIR = resolve(REPO_ROOT, 'local-exports');

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const target = chooseTarget(options, process.env);
  const { initializeApp, applicationDefault } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const app =
    target === 'production'
      ? initializeApp(
          { credential: applicationDefault(), projectId: options.project },
          'export-read-only',
        )
      : initializeApp({ projectId: options.project }, 'export-read-only');
  const db = readOnly(getFirestore(app));
  const projectId = options.projectId ?? (await findProjectId(db, options.name));
  const exported = await exportProject(db, {
    projectId,
    gcpProject: options.project,
    now: new Date(),
  });
  const out = resolve(options.out ?? resolve(EXPORT_DIR, `${projectId}.json`));
  if (!out.startsWith(`${EXPORT_DIR}/`)) {
    throw new ExportRefused(`--out must be under ${EXPORT_DIR} (gitignored); got ${out}`);
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(exported)}\n`, { mode: 0o600 });
  const { counts } = exported;
  console.log(
    `exported (${target}, read only): ${String(counts.keys)} keys, ${String(counts.locales)} locales, ` +
      `${String(counts.releases)} releases, ${String(counts.members)} members; ` +
      `${String(exported.strippedFields.length)} credential-shaped fields dropped -> ${out}`,
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    () => process.exit(0),
    (error: unknown) => {
      console.error(
        `exportProjectReadOnly: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exit(1);
    },
  );
}
