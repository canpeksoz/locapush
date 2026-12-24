/**
 * The write guard: every request a guarded browser context sends passes through `decide`, and only
 * reads reach the network.
 *
 * WHY IT EXISTS. `pnpm test:e2e:prod` walks the golden path against PRODUCTION, signed in as a real
 * owner. "The test only reads" must not depend on the test's author having pressed only read-only
 * buttons, or on the panel never adding a background write. So the property is enforced one level
 * down, on the wire, before a byte leaves the browser.
 *
 * THE SHAPE IS AN ALLOWLIST. A GET, HEAD or OPTIONS goes through: none of the backends this panel
 * talks to changes state on one. Every other method is BLOCKED unless it matches one of the read
 * shapes listed in `decide` below (a Firestore listen, a Firestore query, a read-only callable, the
 * Auth token refresh). A new backend, a new callable or a new Firestore RPC is therefore blocked
 * until somebody writes it into this file, never let through because nobody thought of it.
 *
 * FIRESTORE'S WRITE CHANNEL IS READ, NOT JUST MATCHED. The browser SDK sends every write over a
 * WebChannel stream at `.../google.firestore.v1.Firestore/Write/channel`. Its first message is a
 * handshake that carries no write, and the SDK sends nothing else until the handshake is answered,
 * so blocking the channel outright would also hide WHAT the page tried to write. Each POST body is
 * decoded instead: one that carries a non-empty `writes` array is blocked and its document names
 * are recorded; one that does not parse is blocked (fail closed); only a body with no `writes` at
 * all (the handshake, a close) is let through.
 *
 * PASSIVE WRITES. The redesigned shell writes three things by itself on every load, with no click
 * from anyone: `acceptInvites` (`v2/shell/accept-invites.ts`), my membership's `lastActiveAt`
 * (`v2/shell/presence.ts`) and the `metrics` telemetry batch (`v2/telemetry/index.ts`). They are
 * blocked like everything else and never reach production; they are recorded as `passive` instead
 * of failing the run, because a read-only walk of v2 cannot avoid triggering them. Any write that
 * is not exactly one of those shapes is `unexpected`, and the specs fail on it.
 *
 * This file uses only erasable TypeScript and imports nothing relative, because
 * `scripts/e2e-prod-login.mjs` imports it straight through Node 24's type stripping.
 */
import type { Browser, BrowserContext, BrowserContextOptions, Request, Route } from 'playwright';

/** The callables that only read. Each was checked in code, not assumed from its name. */
export const READ_ONLY_CALLABLES: readonly string[] = [
  // `functions/src/serving/callables.ts`: membership check, then three HTTP GETs of the public
  // bundle and a hash. No Firestore or Storage write.
  'checkServing',
  // `functions/src/runs/runs.ts` `estimateTranslation`: `resolveScope` reads the project and its
  // keys, `plan` counts. It creates no run and queues nothing (`startRun` is the one that writes).
  'estimateTranslation',
];

/** What a blocked request was. */
export type BlockedKind =
  'firestore-write' | 'callable' | 'storage-write' | 'auth-write' | 'websocket' | 'unknown-write';

export interface Decision {
  verdict: 'allow' | 'block';
  /** Set when blocked. */
  kind?: BlockedKind;
  /** One line: why. */
  reason: string;
  /** Firestore document paths a blocked write named (`workspaces/operator/members/u1`). */
  documents?: string[];
  /** Set when blocked and it is one of the shell's own background writes (see the header). */
  passive?: boolean;
}

export interface BlockedRequest extends Decision {
  method: string;
  url: string;
}

/** The request as `decide` needs it: a plain object, so the rules can be tested without a browser. */
export interface RequestShape {
  method: string;
  url: string;
  postData: string | null;
}

export interface GuardOptions {
  /**
   * `test` (default): block every non-read. `login`: the same data-plane rules, but sign-in itself
   * is allowed (Google's account pages, `accounts:signInWithIdp`), because signing in is what the
   * login script is for.
   */
  mode?: 'test' | 'login';
  /**
   * Origins (`http://127.0.0.1:5001`) that serve callables at `/{project}/{region}/{name}`, i.e. a
   * Functions emulator. Production callables are recognised by their `*.cloudfunctions.net` host.
   */
  functionsOrigins?: readonly string[];
  /** Origins a WebSocket may open to (a Vite dev server's hot reload). Default: none. */
  websocketOrigins?: readonly string[];
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Firestore REST methods that only read (`projects/.../documents:runQuery`). */
const FIRESTORE_READ_RPCS = new Set([
  'runQuery',
  'runAggregationQuery',
  'batchGet',
  'listCollectionIds',
  'partitionQuery',
]);

function hostPath(url: URL): string {
  return `${url.host}${url.pathname}`;
}

/** The callable name, if `url` is a callable endpoint. */
function callableName(url: URL, functionsOrigins: readonly string[]): string | undefined {
  const segments = url.pathname.split('/').filter((part) => part !== '');
  // The Functions SDK calls `https://{region}-{project}.cloudfunctions.net/{name}`. A Cloud Run
  // URL is not recognised on purpose: it lands in "no read rule" below and is blocked.
  if (url.hostname.endsWith('.cloudfunctions.net')) return segments[0];
  if (functionsOrigins.includes(url.origin)) return segments[2];
  return undefined;
}

interface FirestoreWrite {
  update?: { name?: unknown; fields?: Record<string, unknown> };
  delete?: unknown;
  transform?: { document?: unknown };
  updateMask?: { fieldPaths?: unknown };
  updateTransforms?: { fieldPath?: unknown }[];
}

/** `projects/p/databases/(default)/documents/a/b` -> `a/b`. */
function documentPath(name: unknown): string {
  if (typeof name !== 'string') return '?';
  const marker = '/documents/';
  const at = name.indexOf(marker);
  return at === -1 ? name : name.slice(at + marker.length);
}

function writeDocument(write: FirestoreWrite): string {
  if (write.update !== undefined) return documentPath(write.update.name);
  if (write.delete !== undefined) return documentPath(write.delete);
  if (write.transform !== undefined) return documentPath(write.transform.document);
  return '?';
}

/**
 * Is this one write exactly one of the shell's own background writes?
 *
 *   - presence: an update of `workspaces/{ws}/members/{uid}` touching `lastActiveAt` and nothing
 *     else (`updateDoc(..., { lastActiveAt: serverTimestamp() })`).
 *   - telemetry: a set of `metrics/{id}` whose fields are `name` and `props` (and `at`, the server
 *     timestamp, which arrives as a transform).
 */
function isPassiveWrite(write: FirestoreWrite): boolean {
  if (write.update === undefined) return false;
  const path = documentPath(write.update.name);
  const fields = Object.keys(write.update.fields ?? {});
  const mask = Array.isArray(write.updateMask?.fieldPaths)
    ? (write.updateMask.fieldPaths as unknown[])
    : [];
  const transforms = (write.updateTransforms ?? []).map((t) => t.fieldPath);
  if (/^workspaces\/[^/]+\/members\/[^/]+$/.test(path)) {
    return (
      fields.every((f) => f === 'lastActiveAt') &&
      mask.every((f) => f === 'lastActiveAt') &&
      transforms.every((f) => f === 'lastActiveAt')
    );
  }
  if (/^metrics\/[^/]+$/.test(path)) {
    return (
      write.updateMask === undefined &&
      fields.every((f) => f === 'name' || f === 'props' || f === 'at') &&
      transforms.every((f) => f === 'at')
    );
  }
  return false;
}

/**
 * Decode a WebChannel POST body (`count=1&ofs=0&req0___data__=<json>`) into its messages.
 * Returns `undefined` when any message does not parse: the caller blocks on that.
 */
function webChannelMessages(body: string): unknown[] | undefined {
  const messages: unknown[] = [];
  const params = new URLSearchParams(body);
  for (const [name, value] of params) {
    if (!/^req\d+___data__$/.test(name)) continue;
    try {
      messages.push(JSON.parse(value));
    } catch {
      return undefined;
    }
  }
  return messages;
}

function writesIn(message: unknown): FirestoreWrite[] {
  const writes = (message as { writes?: unknown } | null)?.writes;
  return Array.isArray(writes) ? (writes as FirestoreWrite[]) : [];
}

function firestoreWrite(writes: FirestoreWrite[], reason: string): Decision {
  return {
    verdict: 'block',
    kind: 'firestore-write',
    reason,
    documents: writes.map(writeDocument),
    passive: writes.length > 0 && writes.every(isPassiveWrite),
  };
}

/** The guard's whole policy. Pure, so `e2e/write-guard.spec.ts` can test it without a browser. */
export function decide(request: RequestShape, options: GuardOptions = {}): Decision {
  const mode = options.mode ?? 'test';
  const method = request.method.toUpperCase();
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { verdict: 'block', kind: 'unknown-write', reason: 'unparseable URL' };
  }
  if (url.protocol === 'data:' || url.protocol === 'blob:') {
    return { verdict: 'allow', reason: 'local resource' };
  }
  if (SAFE_METHODS.has(method)) return { verdict: 'allow', reason: `${method} reads` };

  const path = url.pathname;

  // Firestore, WebChannel (production host and the emulator alike: the path is the same).
  if (path.includes('/google.firestore.v1.Firestore/Listen/')) {
    return { verdict: 'allow', reason: 'Firestore listen stream' };
  }
  if (path.includes('/google.firestore.v1.Firestore/Write/')) {
    const messages = webChannelMessages(request.postData ?? '');
    if (messages === undefined) {
      return firestoreWrite([], 'Firestore write stream: body did not parse (fail closed)');
    }
    const writes = messages.flatMap(writesIn);
    if (writes.length === 0)
      return { verdict: 'allow', reason: 'Firestore write-stream handshake' };
    return firestoreWrite(writes, 'Firestore write stream carrying writes');
  }
  if (path.includes('/google.firestore.')) {
    return firestoreWrite([], `Firestore RPC not on the read list: ${path}`);
  }
  // Firestore, REST (`/v1/projects/{p}/databases/{d}/documents:runQuery`).
  const rest =
    /^\/v1(?:beta\d)?\/projects\/[^/]+\/databases\/[^/]+\/documents(?:\/.*)?:(\w+)$/.exec(path);
  if (rest !== null || url.hostname === 'firestore.googleapis.com') {
    const rpc = rest?.[1] ?? '';
    if (FIRESTORE_READ_RPCS.has(rpc)) return { verdict: 'allow', reason: `Firestore ${rpc}` };
    let writes: FirestoreWrite[] = [];
    try {
      writes = writesIn(JSON.parse(request.postData ?? 'null'));
    } catch {
      // Recorded without document names; blocked either way.
    }
    return {
      ...firestoreWrite(writes, `Firestore ${rpc === '' ? path : rpc}`),
      passive: false,
    };
  }

  // Callables.
  const callable = callableName(url, options.functionsOrigins ?? []);
  if (callable !== undefined) {
    if (READ_ONLY_CALLABLES.includes(callable)) {
      return { verdict: 'allow', reason: `read-only callable ${callable}` };
    }
    return {
      verdict: 'block',
      kind: 'callable',
      reason: `callable ${callable} is not on the read-only list`,
      passive: callable === 'acceptInvites',
    };
  }

  // Storage: Firebase Storage's REST API (`/v0/b/...`, emulator included) and GCS uploads.
  if (
    url.hostname === 'firebasestorage.googleapis.com' ||
    url.hostname === 'storage.googleapis.com' ||
    path.startsWith('/v0/b/') ||
    path.startsWith('/upload/storage/')
  ) {
    return { verdict: 'block', kind: 'storage-write', reason: `Storage ${method} ${path}` };
  }

  // Auth (production hosts, or the emulator's `/identitytoolkit.googleapis.com/...` paths).
  const auth = hostPath(url);
  if (auth.includes('securetoken.googleapis.com/v1/token')) {
    return { verdict: 'allow', reason: 'ID token refresh' };
  }
  if (auth.includes('identitytoolkit.googleapis.com/')) {
    if (auth.endsWith('/accounts:lookup')) return { verdict: 'allow', reason: 'account lookup' };
    if (mode === 'login') return { verdict: 'allow', reason: 'sign-in (login mode)' };
    return { verdict: 'block', kind: 'auth-write', reason: `Auth ${path}` };
  }

  if (mode === 'login') return { verdict: 'allow', reason: 'sign-in pages (login mode)' };
  return {
    verdict: 'block',
    kind: 'unknown-write',
    reason: `${method} to a destination with no read rule: ${url.origin}${path}`,
  };
}

export interface WriteGuard {
  /** Every request the guard blocked, in order. */
  readonly blocked: BlockedRequest[];
  /** How many Write-channel bodies were decoded (the guard's own liveness, for a control). */
  readonly inspectedWriteBodies: () => number;
  /** Blocked requests that are not one of the shell's own background writes. */
  unexpected(): BlockedRequest[];
  /** Blocked background writes (see the header). */
  passive(): BlockedRequest[];
}

function shape(request: Request): RequestShape {
  let postData: string | null = null;
  try {
    postData = request.postData();
  } catch {
    // A binary body: no read shape is binary, so `decide` blocks it for its method alone.
  }
  return { method: request.method(), url: request.url(), postData };
}

/**
 * A new browser context with the guard installed before any page exists.
 *
 * Service workers are blocked: a request a service worker makes is not seen by `context.route`,
 * and a guard with a side door is not a guard.
 */
export async function newGuardedContext(
  browser: Browser,
  contextOptions: BrowserContextOptions,
  options: GuardOptions = {},
): Promise<{ context: BrowserContext; guard: WriteGuard }> {
  const context = await browser.newContext({ ...contextOptions, serviceWorkers: 'block' });
  const guard = await installWriteGuard(context, options);
  return { context, guard };
}

/**
 * Install the guard on a context that has no page yet (`launchPersistentContext` hands one over
 * that way). Prefer `newGuardedContext`.
 */
export async function installWriteGuard(
  context: BrowserContext,
  options: GuardOptions = {},
): Promise<WriteGuard> {
  const blocked: BlockedRequest[] = [];
  let inspected = 0;
  await context.route('**/*', async (route: Route) => {
    const request = shape(route.request());
    if (
      request.url.includes('/google.firestore.v1.Firestore/Write/') &&
      request.method === 'POST'
    ) {
      inspected += 1;
    }
    const decision = decide(request, options);
    if (decision.verdict === 'allow') {
      await route.fallback();
      return;
    }
    blocked.push({ ...decision, method: request.method, url: request.url });
    await route.abort('blockedbyclient');
  });
  const websocketOrigins = options.websocketOrigins ?? [];
  await context.routeWebSocket(/.*/, (ws) => {
    const origin = new URL(ws.url().replace(/^ws/, 'http')).origin;
    if (options.mode === 'login' || websocketOrigins.includes(origin)) {
      ws.connectToServer();
      return;
    }
    // Not connected: the page gets a socket that goes nowhere.
    blocked.push({
      verdict: 'block',
      kind: 'websocket',
      reason: 'WebSocket to a destination with no read rule',
      method: 'WEBSOCKET',
      url: ws.url(),
    });
    void ws.close();
  });
  return {
    blocked,
    inspectedWriteBodies: () => inspected,
    unexpected: () => blocked.filter((entry) => entry.passive !== true),
    passive: () => blocked.filter((entry) => entry.passive === true),
  };
}

/** One line per blocked request, for a failure message or an annotation. */
export function describeBlocked(entries: readonly BlockedRequest[]): string {
  return entries
    .map(
      (entry) =>
        `${entry.kind ?? '?'}: ${entry.method} ${entry.url.split('?')[0] ?? ''} — ${entry.reason}` +
        (entry.documents !== undefined && entry.documents.length > 0
          ? ` [${entry.documents.join(', ')}]`
          : ''),
    )
    .join('\n');
}
