/**
 * A project's own engine keys: what the three callables do, and what the worker reads.
 *
 * THE DOCUMENT. `projects/{p}/engineKeys/{engine}` for `engine` in `BYO_ENGINES`:
 *
 *   { v, kekId, iv, ciphertext, tag,   // the sealed key (`./crypto.ts`)
 *     suffix,                          // last four characters, for the panel's mask
 *     verifiedAt,                      // Timestamp of the last check the provider passed, or null
 *     setBy, setAt }                   // uid and server time of the write
 *
 * `firestore.rules` denies the whole `engineKeys` collection to every client, Owner included, so
 * these documents are reachable only through the Admin SDK, i.e. only through this module.
 *
 * THE PLAINTEXT exists in three places, all in memory: the `setEngineKey` request while it is
 * checked and sealed, and the provider config the worker builds for one project for one run. It is
 * never logged, never returned, never written unsealed and never put in an error message.
 */

import type { Firestore, Timestamp } from 'firebase-admin/firestore';
import {
  BYO_ENGINES,
  MAX_ENGINE_KEY_LENGTH,
  engineKeyDocPath,
  engineKeySuffix,
  isByoEngine,
  type ByoEngine,
  type EngineKeyRefusal,
  type EngineKeyStatus,
  type EngineKeyStatusResponse,
  type SetEngineKeyResponse,
} from '@locapush/shared';
import { openEngineKey, sealEngineKey, type Kek, type SealedKey } from './crypto';
import type { EngineKeyVerifier } from './verify';

export interface EngineKeyDeps {
  db: Firestore;
  now: () => Date;
  /** The KEK, or `undefined` when this deployment has none. Read per call. */
  kek: () => Kek | undefined;
  verify: EngineKeyVerifier;
}

/** A refusal with a fixed, human sentence and a machine reason. Never carries the key. */
export class EngineKeyError extends Error {
  readonly code: 'failed-precondition' | 'invalid-argument';
  readonly reason: EngineKeyRefusal;

  constructor(code: EngineKeyError['code'], reason: EngineKeyRefusal, message: string) {
    super(message);
    this.name = 'EngineKeyError';
    this.code = code;
    this.reason = reason;
  }
}

export function isEngineKeyError(error: unknown): error is EngineKeyError {
  return error instanceof EngineKeyError;
}

const NOT_AVAILABLE = new EngineKeyError(
  'failed-precondition',
  'not-available',
  'Your own API keys cannot be saved in this workspace yet. Ask the Locapush administrator to turn them on.',
);

const ENGINE_NAME: Record<ByoEngine, string> = { deepl: 'DeepL', claude: 'Claude' };

/** The engine off a request, or a refusal. */
export function requireByoEngine(data: unknown): ByoEngine {
  const value = (data as { engine?: unknown } | null)?.engine;
  if (!isByoEngine(value)) {
    throw new EngineKeyError(
      'invalid-argument',
      'malformed',
      'Only DeepL and Claude take your own API key. Google runs on our account.',
    );
  }
  return value;
}

/**
 * The key off a request, trimmed, or a refusal. Printable ASCII only: every real DeepL and
 * Anthropic key is, and a control character or a space inside one is a paste accident.
 */
export function requireEngineKey(data: unknown): string {
  const value = (data as { key?: unknown } | null)?.key;
  const key = typeof value === 'string' ? value.trim() : '';
  if (key.length < 8 || key.length > MAX_ENGINE_KEY_LENGTH || !/^[\x21-\x7e]+$/.test(key)) {
    throw new EngineKeyError(
      'invalid-argument',
      'malformed',
      'That does not look like an API key. Copy it again from your provider and paste it here.',
    );
  }
  return key;
}

/**
 * Check, seal and store one engine's key. The caller has already passed
 * `assertProjectCapability(..., 'manageEngineKeys')`.
 */
export async function setEngineKey(
  deps: EngineKeyDeps,
  input: { projectId: string; engine: ByoEngine; key: string; uid: string },
): Promise<SetEngineKeyResponse> {
  // KEK first: with no way to seal the key, it is not even sent to the provider.
  const kek = deps.kek();
  if (kek === undefined) throw NOT_AVAILABLE;

  const check = await deps.verify(input.engine, input.key);
  if (check === 'rejected') {
    throw new EngineKeyError(
      'invalid-argument',
      'rejected',
      `${ENGINE_NAME[input.engine]} did not accept this key. Check it and paste it again.`,
    );
  }

  const sealed = sealEngineKey(kek, input.projectId, input.engine, input.key);
  const now = deps.now();
  const suffix = engineKeySuffix(input.key);
  await deps.db.doc(engineKeyDocPath(input.projectId, input.engine)).set({
    ...sealed,
    suffix,
    verifiedAt: check === 'verified' ? now : null,
    setBy: input.uid,
    setAt: now,
  });
  return { engine: input.engine, suffix, verified: check === 'verified' };
}

/** Remove one engine's key. Works with no KEK too: removing must never be blocked. */
export async function clearEngineKey(
  deps: Pick<EngineKeyDeps, 'db'>,
  input: { projectId: string; engine: ByoEngine },
): Promise<{ engine: ByoEngine; cleared: true }> {
  await deps.db.doc(engineKeyDocPath(input.projectId, input.engine)).delete();
  return { engine: input.engine, cleared: true };
}

function isoOf(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  const maybe = value as Partial<Timestamp> | null | undefined;
  return typeof maybe?.toDate === 'function' ? maybe.toDate().toISOString() : null;
}

/**
 * Per engine: set or not, the masked suffix (managers only), and when it last passed a check.
 * Reads only the non-secret fields; nothing here decrypts.
 */
export async function getEngineKeyStatus(
  deps: Pick<EngineKeyDeps, 'db' | 'kek'>,
  input: { projectId: string; canManage: boolean },
): Promise<EngineKeyStatusResponse> {
  const engines = {} as Record<ByoEngine, EngineKeyStatus>;
  for (const engine of BYO_ENGINES) {
    const snapshot = await deps.db.doc(engineKeyDocPath(input.projectId, engine)).get();
    const suffix: unknown = snapshot.exists ? snapshot.get('suffix') : undefined;
    engines[engine] = snapshot.exists
      ? {
          set: true,
          suffix: input.canManage && typeof suffix === 'string' ? suffix : null,
          verifiedAt: isoOf(snapshot.get('verifiedAt')),
        }
      : { set: false, suffix: null, verifiedAt: null };
  }
  return { engines, available: deps.kek() !== undefined, canManage: input.canManage };
}

/** One engine's key for one run: the key, or why the project's key cannot be used. */
export type ProjectEngineKey = { key: string } | { unusable: string };
export type ProjectEngineKeys = Partial<Record<ByoEngine, ProjectEngineKey>>;

/**
 * The keys a project brought, decrypted, for the worker. An engine with no document is absent, and
 * the deployment's own secret is used for it, exactly as before BYO existed.
 *
 * A DOCUMENT THAT CANNOT BE OPENED IS NOT A FALLBACK. If the KEK is missing or wrong, the engine is
 * reported unusable for this project rather than quietly billed to the deployment's key: the
 * project asked for its own account, and spending somebody else's is not a recovery.
 */
export async function readProjectEngineKeys(
  db: Firestore,
  kek: Kek | undefined,
  projectId: string,
): Promise<ProjectEngineKeys> {
  const keys: ProjectEngineKeys = {};
  for (const engine of BYO_ENGINES) {
    const snapshot = await db.doc(engineKeyDocPath(projectId, engine)).get();
    if (!snapshot.exists) continue;
    if (kek === undefined) {
      keys[engine] = {
        unusable: `${engine} is not configured for this project: its own key is stored, but this deployment has no BYO_KEY_ENCRYPTION_KEY to read it with`,
      };
      continue;
    }
    try {
      keys[engine] = {
        key: openEngineKey(kek, projectId, engine, snapshot.data() as Partial<SealedKey>),
      };
    } catch {
      keys[engine] = {
        unusable: `${engine} is not configured for this project: its own key could not be decrypted. Remove it and add it again`,
      };
    }
  }
  return keys;
}
