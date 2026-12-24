import { getApps, initializeApp } from 'firebase-admin/app';
import { setGlobalOptions } from 'firebase-functions';
import { onRequest } from 'firebase-functions/https';
import { version } from '../package.json';

// Deployed region for every function in this codebase. europe-west1 sits next
// to the Firestore database and the bundle bucket; a function in another region
// would pay a cross-region round trip on every read.
setGlobalOptions({ region: 'europe-west1', maxInstances: 10 });

// The Admin SDK is initialised exactly once per instance, at module load. It
// bypasses security rules, which is precisely why the release and bundle write
// paths (M3) live here rather than in the panel.
if (getApps().length === 0) {
  initializeApp();
}

/**
 * Machine translation, M3's first real behaviour.
 *
 * Two deployable things, and the split is the architecture: `enqueueMachineTranslation` is a
 * callable because `firestore.rules` denies every client write to `mtQueue`, and `mtWorker` is
 * scheduled because a Firestore trigger must never call the translation API — one key edit
 * enqueues one document per cell, and the worker groups them into one Message Batches job per
 * target locale instead of 55 requests. Both live in `./mt`; this file only names them, so what
 * gets deployed is visible in one place.
 *
 * `mtWorker` wants the `ANTHROPIC_API_KEY` secret, declared where it is used rather than here. It
 * is OPTIONAL: this codebase deploys while that secret has no version, and the Claude provider then
 * reports itself unavailable and the worker skips it, leaving every queued cell untouched and
 * `pending`. `firebase functions:secrets:set ANTHROPIC_API_KEY` plus one line in
 * `./mt/secrets.ts` is what turns machine translation on — see `docs/mt-providers.md`.
 */
export { enqueueMachineTranslationCallable as enqueueMachineTranslation } from './mt';
export { mtWorkerScheduled as mtWorker } from './mt';

/**
 * Publishing, and rolling back.
 *
 * Both are callables rather than triggers because publishing is something a human decides, and
 * both write through the Admin SDK because a version directory in Storage and the manifest that
 * names it are not things a browser may write. The ordering rule they implement -- every locale
 * file, then the manifest, then the release doc -- is what makes a half-finished run leave the
 * manifest pointing at the previous version instead of a partial one.
 */
export { publishRelease, rollbackRelease } from './publish/callables';

/**
 * Is what we published actually being served?
 *
 * A callable and not a browser fetch, because the bundles bucket sends no `Access-Control-Allow-Origin`
 * and a panel-side fetch would fail while everything was correct. See that file's header.
 */
export { checkServing } from './serving/callables';

/**
 * The locale list, changed on a project that already has keys.
 *
 * It is a Function and not a field write because every key carries its own per-locale maps, so the
 * list and the keys have to move together or not at all. `projects/set-locales.ts` carries the
 * three-phase ordering that makes a half-finished run harmless.
 */
export { setProjectLocalesCallable as setProjectLocales } from './projects/callables';

/**
 * M4 bulk translate: estimate, run, stop, undo.
 *
 * A run is ordinary `mtQueue` work tagged with a run id, driven 50 cells at a time through the
 * worker's own engine path and continued by `mtWorker` past the callable's timeout. The run
 * document `projects/{p}/translationRuns/{runId}` is what the panel subscribes to. See
 * `runs/runs.ts`.
 */
export { estimateTranslationCallable as estimateTranslation } from './runs/callables';
export { runBulkTranslationCallable as runBulkTranslation } from './runs/callables';
export { stopTranslationRunCallable as stopTranslationRun } from './runs/callables';
export { undoTranslationRunCallable as undoTranslationRun } from './runs/callables';

/**
 * Workspace team management (M6): invites, acceptance on sign-in, role changes, removal.
 *
 * Callables rather than rule-governed client writes because creating or removing a membership
 * moves the workspace's `memberUids` in the same transaction, and the last-owner guard needs the
 * whole member list -- neither of which a rule can require. See `workspaces/members.ts`.
 */
export {
  acceptInvitesCallable as acceptInvites,
  createInviteCallable as createInvite,
  recordImportCallable as recordImport,
  removeMemberCallable as removeMember,
  revokeInviteCallable as revokeInvite,
  setMemberRoleCallable as setMemberRole,
} from './workspaces/callables';

/**
 * Company domains (ruling 2026-11-09): the workspace Owner registers a company's email
 * domain before anyone at it can be invited. Callables because the company record and the
 * sign-in allow-list (`config/auth`) move in one transaction, and the rules grant no client write
 * on either. See `workspaces/companies.ts`.
 */
export {
  registerCompanyCallable as registerCompany,
  removeCompanyCallable as removeCompany,
} from './workspaces/callables';

/**
 * Bring-your-own engine key (option B): set, remove and read the status of a project's own DeepL or
 * Claude key, stored AES-256-GCM encrypted in a server-only document. Off until the
 * `BYO_KEY_ENCRYPTION_KEY` secret has a version and is listed in `SECRETS_WITH_A_VERSION`; until
 * then `setEngineKey` refuses with a human sentence. See `engine-keys/store.ts`.
 */
export {
  clearEngineKeyCallable as clearEngineKey,
  getEngineKeyStatusCallable as getEngineKeyStatus,
  setEngineKeyCallable as setEngineKey,
} from './engine-keys/callables';

/** The body every health check returns. */
export interface HealthCheckBody {
  readonly ok: true;
  readonly service: 'locapush-functions';
  readonly version: string;
}

/**
 * The slice of an express response the health check touches. Narrowing it this
 * way is what lets the unit test call the handler with a two-method stub
 * instead of standing up a server.
 */
export interface HealthCheckResponse {
  status(code: number): unknown;
  json(body: HealthCheckBody): unknown;
}

/**
 * The Locapush MCP connector (`docs/mcp-design.md`): one public HTTPS function that signs people in
 * with OAuth and lets their own AI agent set up apps, push translations and publish them.
 */
export { mcp } from './mcp';

/** Answer a health check. Exported separately so it can be unit tested. */
export function healthCheckHandler(response: HealthCheckResponse): void {
  response.status(200);
  response.json({ ok: true, service: 'locapush-functions', version });
}

/**
 * Liveness probe. It is the only function in M0: it proves the codebase
 * builds, deploys and answers, and gives the deploy pipeline something to
 * assert against before any real behaviour exists.
 */
// Private by decision (DEPLOY.md): firebase-tools makes a new onRequest public unless told otherwise.
export const healthCheck = onRequest({ invoker: 'private' }, (_request, response) => {
  healthCheckHandler(response);
});
