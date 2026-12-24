/**
 * AES-256-GCM for a project's own engine key (BYO key, option B — `docs/DECISIONS.md`).
 *
 * THE KEY-ENCRYPTION KEY (KEK) is one deployment secret, `BYO_KEY_ENCRYPTION_KEY`: 32 random
 * bytes, base64. It is declared through `optionalSecret`, so it is unbound — and this module
 * reports "not available" — until it has a version and is listed in `SECRETS_WITH_A_VERSION`.
 *
 * WHAT IS STORED per (project, engine): a fresh random 12-byte IV, the ciphertext, the 16-byte
 * GCM tag, and `kekId`, a short fingerprint of the KEK that sealed it. The associated data binds the
 * ciphertext to its project and engine, so a document copied to another project or engine fails
 * authentication instead of decrypting into somebody else's bill.
 *
 * NOTHING HERE LOGS, AND NO ERROR CARRIES THE PLAINTEXT. Errors are fixed sentences.
 * `functions/test/engine-keys-secrecy.test.ts` greps this directory's log calls and runs every
 * path with a sentinel key to hold that.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { BYO_KEY_ENCRYPTION_KEY, type ByoEngine } from '@locapush/shared';
import { optionalSecret } from '../mt/secrets';

/** The KEK, as an optional deployment secret. Spread `.binding` into every function that uses it. */
export const BYO_KEK_SECRET = optionalSecret(BYO_KEY_ENCRYPTION_KEY);

/** Bumped only if the envelope format changes. */
export const ENVELOPE_VERSION = 1;

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** A parsed KEK: the 32 bytes and the fingerprint written beside every ciphertext it seals. */
export interface Kek {
  readonly key: Buffer;
  readonly id: string;
}

/** The sealed form, as stored. `iv`, `ciphertext` and `tag` are base64. */
export interface SealedKey {
  v: number;
  kekId: string;
  iv: string;
  ciphertext: string;
  tag: string;
}

/** Thrown when sealing or opening fails. The message is fixed and never contains key material. */
export class EngineKeyCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngineKeyCryptoError';
  }
}

/**
 * The KEK from a raw secret value, or `undefined` when there is none or it is not 32 bytes.
 *
 * A wrong-length value is treated as absent rather than stretched or hashed into shape: a KEK that
 * was pasted wrong must stop the feature, not quietly become a weaker key.
 */
export function parseKek(raw: string | undefined): Kek | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return undefined;
  const key = Buffer.from(trimmed, 'base64');
  if (key.length !== 32) return undefined;
  const id = createHash('sha256').update('tms-byo-kek-id').update(key).digest('hex').slice(0, 12);
  return { key, id };
}

/** The KEK this instance was given, read at call time (the secret is injected per instance). */
export function liveKek(): Kek | undefined {
  return parseKek(BYO_KEK_SECRET.value());
}

function aad(projectId: string, engine: ByoEngine): Buffer {
  return Buffer.from(`tms-byo:v${String(ENVELOPE_VERSION)}:${projectId}:${engine}`, 'utf8');
}

export function sealEngineKey(
  kek: Kek,
  projectId: string,
  engine: ByoEngine,
  plaintext: string,
): SealedKey {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', kek.key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad(projectId, engine));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    v: ENVELOPE_VERSION,
    kekId: kek.id,
    iv: iv.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

/** Decrypt, or throw {@link EngineKeyCryptoError}. A wrong tag, IV, AAD or KEK all land here. */
export function openEngineKey(
  kek: Kek,
  projectId: string,
  engine: ByoEngine,
  sealed: Partial<SealedKey>,
): string {
  if (
    sealed.v !== ENVELOPE_VERSION ||
    typeof sealed.iv !== 'string' ||
    typeof sealed.ciphertext !== 'string' ||
    typeof sealed.tag !== 'string'
  ) {
    throw new EngineKeyCryptoError('The stored key is not in a format this build can read.');
  }
  if (sealed.kekId !== kek.id) {
    throw new EngineKeyCryptoError(
      'The stored key was encrypted with a different key-encryption key.',
    );
  }
  const iv = Buffer.from(sealed.iv, 'base64');
  const tag = Buffer.from(sealed.tag, 'base64');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new EngineKeyCryptoError('The stored key is not in a format this build can read.');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', kek.key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad(projectId, engine));
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(Buffer.from(sealed.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    // Node's own message is "Unsupported state or unable to authenticate data"; replaced with a
    // fixed one so nothing about the inputs can ride out on it.
    throw new EngineKeyCryptoError('The stored key failed its integrity check.');
  }
}
