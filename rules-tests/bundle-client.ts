/**
 * The CLIENT half of the over-the-air path: reading a published bundle the way
 * a shipped app reads it, and nothing else.
 *
 * WHY THIS IS A SEPARATE MODULE FROM `publish-harness.ts`. That file builds an
 * Admin SDK app: it holds credentials, it bypasses every access check by
 * definition, and every read it performs is a read no phone could perform.
 * Proving "the app can read what the publisher wrote" with it would prove
 * nothing at all -- it is the publisher reading its own bytes back. So this
 * module imports NO firebase package, holds no app handle, and reaches the
 * emulator over plain HTTP with `fetch`. If anything here ever needs
 * `firebase-admin`, the instrument has stopped measuring its subject.
 *
 * WHICH ENDPOINT, AND WHY IT CHANGED ON 2026-09-11. The Storage emulator serves
 * several HTTP surfaces on the same port and they behave differently, so the
 * choice is load-bearing. This module used to use the Firebase Storage API,
 * `/v0/b/{bucket}/o/{percent-encoded path}`, because that surface evaluates
 * `storage.rules` and the bundles were then served out of the default Firebase
 * bucket under a `bundles/** allow read: if true` clause.
 *
 * That is no longer where bundles live. They were moved to a dedicated bucket,
 * `__FIREBASE_PROJECT_ID__-bundles`, which is a plain GCS bucket with a bucket-wide
 * `allUsers` IAM binding -- public read comes from IAM, and Firebase Storage
 * rules are NEVER CONSULTED for it (DEPLOY.md carries the decision; the default
 * bucket's `storage.rules` is now deny-all). Apps fetch it at
 *
 *     https://storage.googleapis.com/__FIREBASE_PROJECT_ID__-bundles/bundles/{projectId}/{path}
 *
 * which is `{base}/bundles/{projectId}/{entryPath}` -- exactly the string
 * `wire.dart` concatenates, with REAL SLASHES and no percent-encoding. The
 * emulator answers that same shape at `GET /{bucket}/{object path}`, so that is
 * the surface used here now.
 *
 * SO THE ENDPOINT THIS FILE ONCE CALLED A HAZARD IS NOW THE SUBJECT. Measured
 * 2026-09-10 and again 2026-09-11, the GCS-style path performs NO authorization
 * check whatsoever: an object the deny-all `storage.rules` refuses to every
 * client still comes back 200 with its body. When bundles were rules-governed
 * that made it the wrong instrument -- a reader pointed at it passed locally and
 * could 403 in production. Now it is the right one, for the same reason
 * inverted: production's `storage.googleapis.com` does not consult
 * `storage.rules` either, so a surface that ignores them is the faithful model
 * and `/v0` is the one that would now measure the wrong thing. Measured
 * 2026-09-11, under the deny-all rules:
 *
 *     GET /v0/b/demo-locapush/o/bundles%2Fp1%2F1%2Ftr.json?alt=media  -> 403 "No READ permission"
 *     GET /demo-locapush/bundles/p1/1/tr.json                         -> 200, the body
 *     GET /demo-locapush/bundles/p1/99/tr.json                        -> 404 "No such object"
 *     GET /demo-locapush/internal/secret.txt                          -> 200, the body
 *
 * The last line is the price, and it is stated rather than hidden: this surface
 * authorizes nothing, so THIS SUITE NO LONGER MEASURES READ AUTHORIZATION AT
 * ALL. It cannot: the bundles bucket's public read is an IAM binding, and the
 * emulator models no IAM. What the emulator can still tell us -- and what the
 * suite is for -- is that the bytes, the paths, the hashes and the cache
 * headers agree between the publisher and an independent reader. The
 * authorization half lives in `DEPLOY.md`, which records the binding and the
 * anonymous requests measured against the live bucket; the default bucket's
 * rules are pinned in `storage.test.ts`. The controls in
 * `bundle-over-the-air.test.ts` assert the four lines above, so a silent slide
 * back onto `/v0` fails loudly instead of passing for the wrong reason.
 *
 * Note also what this endpoint does NOT need: `?alt=media`, and any encoding of
 * the object path. Both were `/v0` requirements -- there the whole path
 * collapses into one segment, slashes included. Building the URL here by plain
 * concatenation is not laziness; it is the same string operation `wire.dart`
 * performs, so a path shape the SDK cannot build is a path shape this file
 * cannot build either.
 */

/** The bucket every request addresses; see `publish-harness.ts` on why it is the bare project id. */
const BUCKET = process.env.GCLOUD_PROJECT ?? 'demo-locapush';

export interface ClientRequest {
  /** The object path, e.g. `bundles/p1/1/tr.json`, with real slashes as `wire.dart` builds it. */
  path: string;
  /**
   * An `Authorization` header value, for the ONE control whose subject is that
   * credentials make no difference on this surface.
   *
   * Every other call omits it, and {@link ClientResponse.sentHeaders} reports
   * what actually went out so "unauthenticated" is a measurement rather than a
   * claim about code nobody looked at.
   */
  authorization?: string;
}

export interface ClientResponse {
  /** The URL the request actually went to, so a typo cannot masquerade as a 404. */
  url: string;
  status: number;
  /** Exactly what was sent, for the credential control. Empty on an anonymous read. */
  sentHeaders: Record<string, string>;
  /** The raw octets. A client hashes bytes, not a string it decoded first. */
  bytes: Buffer;
  /** Those same octets as UTF-8, for JSON parsing and for reading an error body. */
  text: string;
  /** A response header, lowercased by `fetch`. `undefined` when absent. */
  header: (name: string) => string | undefined;
}

/**
 * The bundle root a shipped app is configured with, in the emulator.
 *
 * This is the analogue of `https://storage.googleapis.com/__FIREBASE_PROJECT_ID__-bundles`,
 * and it is what `wire.dart` is handed as its base URL. Exported so a test can
 * assert the URL shape rather than trusting it.
 */
export function clientBundleBaseUrl(): string {
  const host = process.env.FIREBASE_STORAGE_EMULATOR_HOST ?? '';
  if (host === '') {
    throw new Error(
      'FIREBASE_STORAGE_EMULATOR_HOST is not set, so there is no emulator to read from. ' +
        'Run this through `firebase emulators:exec --only firestore,storage --project demo-locapush`.',
    );
  }
  return `http://${host}/${BUCKET}`;
}

/**
 * One unauthenticated GET, as a phone would make it.
 *
 * It does not throw on a non-2xx and it does not parse: a 403 and a 404 are
 * results this suite asserts on, and a helper that turned either into an empty
 * object would be the exact failure this lane exists to rule out -- an
 * instrument that reports a hit for a miss.
 */
export async function fetchAsClient(request: ClientRequest): Promise<ClientResponse> {
  const url = `${clientBundleBaseUrl()}/${request.path}`;
  const sentHeaders: Record<string, string> =
    request.authorization === undefined ? {} : { Authorization: request.authorization };

  const response = await fetch(url, { headers: sentHeaders });
  const bytes = Buffer.from(await response.arrayBuffer());

  return {
    url,
    status: response.status,
    sentHeaders,
    bytes,
    text: bytes.toString('utf8'),
    header: (name: string) => response.headers.get(name) ?? undefined,
  };
}

/**
 * The same object, fetched over the Firebase Storage surface instead.
 *
 * Exists ONLY so the controls can show the two surfaces disagreeing under the
 * deny-all rules, which is what proves {@link fetchAsClient} is on the
 * IAM-shaped one and not quietly back on the rules-governed one.
 */
export async function fetchOverFirebaseSurface(path: string): Promise<ClientResponse> {
  const host = process.env.FIREBASE_STORAGE_EMULATOR_HOST ?? '';
  const url = `http://${host}/v0/b/${BUCKET}/o/${encodeURIComponent(path)}?alt=media`;
  const response = await fetch(url);
  const bytes = Buffer.from(await response.arrayBuffer());

  return {
    url,
    status: response.status,
    sentHeaders: {},
    bytes,
    text: bytes.toString('utf8'),
    header: (name: string) => response.headers.get(name) ?? undefined,
  };
}
