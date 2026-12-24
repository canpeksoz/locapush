/**
 * Prove that a BROWSER can actually reach every callable this product deploys.
 *
 * WHY THIS EXISTS, measured on 15 September 2026. A publish on a real project failed with the
 * panel's generic message and no server-side error at all, because the request never reached the
 * server: `publishrelease` carried no `roles/run.invoker` binding, so Cloud Run refused the
 * browser's CORS preflight with HTTP 403 before the container was ever started. `rollbackrelease`
 * was in the same state. Publish and rollback had therefore NEVER worked in production, from
 * 2026-09-11 until it was found, and nothing noticed because nothing exercised them.
 *
 * `healthcheck` answers 403 as well, and THAT one is not the bug: DEPLOY.md decided on 2026-09-11
 * that it stays private. It is worth writing down only because the accident and the decision
 * produced the same observable state — which is exactly why this script classifies every name up
 * front instead of reading a status code and inferring what it ought to have been.
 *
 * THE MECHANISM, read out of firebase-tools' own source on 2026-09-15 rather than inferred --
 * `lib/deploy/functions/release/fabricator.js` in firebase-tools 15.6.0:
 *
 *   - `createV2Function`, at the callable branch:
 *         else if (backend.isCallableTriggered(endpoint)) {
 *           await this.executor.run(() => run.setInvokerCreate(project, serviceName, ["public"]))
 *         }
 *     Unconditional, and it runs AFTER `gcfV2.createFunction` has already returned.
 *
 *   - `updateV2Function`, the same decision: the chain tests `isHttpsTriggered`,
 *     `isDataConnectGraphqlTriggered`, `isTaskQueueTriggered`, `isBlockingTriggered` and
 *     `isScheduleTriggered` -- and there is NO `isCallableTriggered` branch at all. `invoker` stays
 *     `undefined`, the closing `if (invoker)` is false, and nothing is written.
 *
 * SO FOR A v2 CALLABLE THE BINDING IS SET EXACTLY ONCE, AT CREATION, AND NO LATER DEPLOY EVER
 * RE-APPLIES IT. A deploy that creates the function and then dies before that line leaves it
 * permanently unreachable. That is what happened: the deploy of 2026-09-11 12:31 created
 * publishRelease, healthCheck, mtWorker and rollbackRelease, then died at 12:32:04 on
 * `npm error Unsupported URL Type "workspace:"`. Every deploy since has been an update.
 *
 * AND IT CANNOT BE FIXED IN SOURCE. `CallableOptions extends HttpsOptions`, so `invoker: 'public'`
 * on an `onCall` TYPE-CHECKS -- but firebase-functions 7.3.2 emits `callableTrigger: {}` for a
 * callable and never serialises the option, and the CLI's update path has no callable branch to
 * read it with. Writing it would be a line that compiles, reads as a fix, and does nothing.
 *
 * WHICH IS WHY THIS SCRIPT IS NOT A SAFETY NET BUT THE ONLY DETECTOR. Redeploying does not repair
 * it; the repairs are the manual binding below, or deleting the function so the next deploy
 * re-creates it.
 *
 * WHAT IT ASKS, AND WHY IT IS THE RIGHT QUESTION. Not the IAM policy -- that needs a credential and
 * it is a PROXY for the thing that matters. This sends the exact request a browser sends first: an
 * unauthenticated CORS preflight, `OPTIONS` with an `Origin` and `Access-Control-Request-Method`.
 * That is the request that failed for the user, so it is the request this measures. Credential-free
 * for the same reason `check-auth-config.mjs` is: there is nothing here to own or leak.
 *
 * Measured on 2026-09-15, which is why these three states are distinguishable:
 *
 *   | function                  | preflight | Access-Control-Allow-Origin |
 *   | ------------------------- | --------- | --------------------------- |
 *   | enqueueMachineTranslation | 204       | the origin, echoed          |
 *   | checkServing              | 204       | the origin, echoed          |
 *   | publishRelease            | 403       | absent -- THE BUG           |
 *   | mtWorker (scheduled)      | 403       | absent -- CORRECT           |
 *   | healthCheck (onRequest)   | 403       | absent -- CORRECT, decided  |
 *   | a name that does not exist| 404       | absent                      |
 *
 * THE INVERSE CONTROL IS PART OF THE CHECK. `mtWorker` MUST stay unreachable: a fix applied with
 * "make everything public" would otherwise pass this script while exposing a scheduled worker. So
 * every deployed name is classified, and an unclassified one FAILS -- adding a function forces the
 * decision rather than defaulting to silence.
 *
 * THE 404 CONTROL IS ALSO PART OF IT. Without it a wrong region or a renamed export would look
 * exactly like a permission problem, and the script would report a cause that is not the cause.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PRODUCTION_HOSTING_ORIGIN,
  PRODUCTION_PROJECT_ID,
} from '../packages/shared/src/deployment.ts';

const PROJECT_ID = process.env.TMS_PROJECT ?? PRODUCTION_PROJECT_ID;
const REGION = process.env.TMS_REGION ?? 'europe-west1';
const ORIGIN = process.env.TMS_ORIGIN ?? PRODUCTION_HOSTING_ORIGIN;

/**
 * Who is allowed to invoke each deployed name.
 *
 * `browser` means a signed-in person in the panel calls it, so it needs a public invoker binding
 * and does its OWN authorization inside the handler (identity plus project membership) -- the
 * binding only decides whether the request reaches that code at all.
 *
 * `internal` means nothing in a browser may call it.
 *
 * `oauth` means an AI client calls it over plain HTTPS with OAuth, not a browser with a preflight:
 * it must answer its OAuth metadata without a credential (or 503 until MCP_ISSUER_URL is set).
 */
const EXPECTED = {
  publishRelease: 'browser',
  rollbackRelease: 'browser',
  enqueueMachineTranslation: 'browser',
  checkServing: 'browser',
  // M4 bulk translate (2026-11-05): the panel's translate modal, progress dialog and result bar
  // call these four. Not yet deployed when added, so they answer 404 until the next deploy.
  estimateTranslation: 'browser',
  runBulkTranslation: 'browser',
  stopTranslationRun: 'browser',
  undoTranslationRun: 'browser',
  // Item 5a (2026-11-05): the panel calls it after an import commits. 404 until deployed.
  recordImport: 'browser',
  // The Settings > Languages save on a project that already has keys (both UIs).
  setProjectLocales: 'browser',
  // Team page and invite acceptance (M2/M6); every one is called from the panel.
  createInvite: 'browser',
  revokeInvite: 'browser',
  acceptInvites: 'browser',
  setMemberRole: 'browser',
  removeMember: 'browser',
  // Company domains (ruling 2026-11-09): Settings › Companies calls both. 404 until deployed.
  registerCompany: 'browser',
  removeCompany: 'browser',
  // BYO key, option B (2026-11-06): Settings › Auto translation calls all three. 404 until deployed.
  setEngineKey: 'browser',
  clearEngineKey: 'browser',
  getEngineKeyStatus: 'browser',
  // The MCP connector (docs/mcp-design.md): an AI client calls it with an OAuth bearer token and it
  // authorizes every request itself, like the callables. It has no CORS, so no preflight test.
  mcp: 'oauth',
  // BOTH OF THESE ARE DELIBERATELY PRIVATE, and their 403 is the pass rather than the failure.
  //
  // `healthCheck` is an `onRequest`, not a callable, and DEPLOY.md carries the decision of
  // 2026-09-11 in full: liveness is provable with an authenticated call, no uptime monitor points
  // at it, and one user does not justify a public endpoint on the internet. Its 403 was measured
  // that day and accepted. `mtWorker` is scheduled and nothing in a browser may ever reach it.
  healthCheck: 'internal',
  mtWorker: 'internal',
};

const INDEX = fileURLToPath(new URL('../functions/src/index.ts', import.meta.url));

/**
 * Every name `functions/src/index.ts` exports, which is what becomes a deployed function.
 *
 * BOTH SPELLINGS, because the file uses both and the first version of this extractor read only
 * one: `export { x as y } from './m'` for the re-exported ones, and `export const healthCheck =
 * onRequest(...)` for the one declared in place. Missing a spelling here does not fail loudly — it
 * quietly stops checking a function — which is why {@link extractorSelfTest} exists.
 */
function namesIn(source) {
  const names = new Set();
  // Re-exports are read across lines: `export {\n  a as b,\n  c,\n} from '...'` spans several,
  // and a line-by-line reader silently missed every name inside such a block (2026-11-06: all six
  // workspace callables were deployed and never checked).
  for (const block of source.matchAll(/^\s*export\s*\{([^}]*)\}\s*from/gm)) {
    for (const part of block[1].split(',')) {
      const spelled = part.trim();
      if (spelled === '') continue;
      // `a as b` deploys as `b`; a bare `a` deploys as `a`.
      const alias = /\sas\s+(\S+)$/.exec(spelled);
      names.add(alias === null ? spelled : alias[1]);
    }
  }
  for (const raw of source.split('\n')) {
    // A function declared in this file: only `const`, because `export function` in `index.ts` is a
    // helper (`healthCheckHandler`), not a deployed trigger.
    const declared = /^export\s+const\s+([A-Za-z0-9_$]+)\s*=/.exec(raw.trim());
    if (declared !== null) names.add(declared[1]);
  }
  return names;
}

/** The extractor is tested against a reference carrying every spelling, so a miss cannot be silent. */
function extractorSelfTest() {
  const reference = [
    "export { enqueueMachineTranslationCallable as enqueueMachineTranslation } from './mt';",
    "export { publishRelease, rollbackRelease } from './publish/callables';",
    'export const healthCheck = onRequest((_request, response) => {',
    'export function healthCheckHandler(response) {',
    'export {',
    '  acceptInvitesCallable as acceptInvites,',
    '  revokeInvite,',
    "} from './workspaces/callables';",
  ].join('\n');
  const found = namesIn(reference);
  const wanted = [
    'enqueueMachineTranslation',
    'publishRelease',
    'rollbackRelease',
    'healthCheck',
    'acceptInvites',
    'revokeInvite',
  ];
  const missed = wanted.filter((name) => !found.has(name));
  if (missed.length > 0) {
    throw new Error(
      `check-callable-reachability self-test failed: the extractor missed ${missed.join(', ')}. ` +
        'It would have stopped checking those functions silently. Fix the extractor, not the test.',
    );
  }
  if (found.has('healthCheckHandler')) {
    throw new Error(
      'check-callable-reachability self-test failed: the extractor read a plain helper ' +
        '(`export function`) as a deployed function, so it would demand a preflight from something ' +
        'that is not deployed.',
    );
  }
}

function deployedNames() {
  extractorSelfTest();
  return namesIn(readFileSync(INDEX, 'utf8'));
}

async function preflight(name) {
  const url = `https://${REGION}-${PROJECT_ID}.cloudfunctions.net/${name}`;
  const response = await fetch(url, {
    method: 'OPTIONS',
    headers: {
      Origin: ORIGIN,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type,authorization',
    },
  });
  return {
    status: response.status,
    allowOrigin: response.headers.get('access-control-allow-origin'),
  };
}

/** The connector's OAuth discovery document, fetched the way an AI client fetches it. */
async function oauthMetadata(name) {
  const url = `https://${REGION}-${PROJECT_ID}.cloudfunctions.net/${name}/.well-known/oauth-authorization-server`;
  const response = await fetch(url);
  return { status: response.status, allowOrigin: null };
}

const failures = [];
const notes = [];
const fail = (message) => failures.push(message);

// --- the two controls, first, because everything else is read through them ----

const missing = await preflight('noSuchFunction_control');
if (missing.status !== 404) {
  fail(
    `the negative control answered HTTP ${missing.status} instead of 404 for a function that does ` +
      'not exist. A 403 and a 404 can no longer be told apart, so nothing below distinguishes ' +
      '"locked" from "not deployed" and no result here is readable.',
  );
} else {
  notes.push('negative control: a name that does not exist answers 404, not 403');
}

// --- the deployed set must match the classified set --------------------------

const deployed = deployedNames();
if (deployed.size === 0) {
  fail(`read no export names out of ${INDEX} — the extractor is broken, not the deployment`);
} else {
  notes.push(`${String(deployed.size)} exported function name(s) read from functions/src/index.ts`);
}
for (const name of deployed) {
  if (EXPECTED[name] === undefined) {
    fail(
      `${name} is deployed but not classified in this script. Add it to EXPECTED as 'browser' ` +
        "(a person in the panel calls it), 'oauth' (an AI client calls it) or 'internal' " +
        '(nothing in a browser may). A function ' +
        'nobody classified is a function nobody checked.',
    );
  }
}
for (const name of Object.keys(EXPECTED)) {
  if (!deployed.has(name)) {
    fail(
      `${name} is classified here but is no longer exported from functions/src/index.ts. Remove it, ` +
        'or this script is measuring something the product does not deploy.',
    );
  }
}

// --- the measurement ---------------------------------------------------------

for (const [name, audience] of Object.entries(EXPECTED)) {
  if (!deployed.has(name)) continue;
  const { status, allowOrigin } =
    audience === 'oauth' ? await oauthMetadata(name) : await preflight(name);

  if (status === 404) {
    fail(
      `${name}: the preflight answered 404, so no function of that name is deployed in ${REGION}. ` +
        'Either the deploy did not include it, or the panel is calling a different region.',
    );
    continue;
  }

  if (audience === 'browser') {
    if (status === 403) {
      fail(
        `${name}: a browser CANNOT reach this callable. The unauthenticated CORS preflight answered ` +
          '403, so the request never reaches the handler and the panel shows a generic failure ' +
          'with no server-side log. Fix: gcloud run services add-iam-policy-binding ' +
          `${name.toLowerCase()} --region=${REGION} --member=allUsers --role=roles/run.invoker ` +
          `--project=${PROJECT_ID}`,
      );
    } else if (status !== 204 && status !== 200) {
      fail(`${name}: the preflight answered HTTP ${String(status)}, which is neither 204 nor 403`);
    } else if (allowOrigin !== ORIGIN && allowOrigin !== '*') {
      fail(
        `${name}: the preflight succeeded but Access-Control-Allow-Origin is ` +
          `${allowOrigin === null ? 'absent' : allowOrigin}, not ${ORIGIN}. The browser will ` +
          'discard the response.',
      );
    } else {
      notes.push(`${name}: reachable from ${ORIGIN} (preflight ${String(status)})`);
    }
    continue;
  }

  if (audience === 'oauth') {
    if (status === 200) {
      notes.push(`${name}: OAuth metadata answers without a credential`);
    } else if (status === 503) {
      notes.push(
        `${name}: deployed and public, but MCP_ISSUER_URL is not set yet (docs/SELF-HOSTING.md, step 5)`,
      );
    } else if (status === 403) {
      fail(
        `${name}: Cloud Run refused an unauthenticated request (403), so no AI client can connect. ` +
          `Fix: gcloud run services add-iam-policy-binding ${name.toLowerCase()} --region=${REGION} ` +
          `--member=allUsers --role=roles/run.invoker --project=${PROJECT_ID}`,
      );
    } else {
      fail(`${name}: the OAuth metadata answered HTTP ${String(status)}, expected 200 or 503`);
    }
    continue;
  }

  // internal: 403 is the PASS. See the comment on EXPECTED for why each of these is private.
  if (status === 403) {
    notes.push(`${name}: correctly NOT reachable from a browser (preflight 403, as decided)`);
  } else {
    fail(
      `${name}: this is an internal function and a browser preflight answered HTTP ` +
        `${String(status)}. It must answer 403. Remove any allUsers invoker binding on it.`,
    );
  }
}

// ---------------------------------------------------------------------------

for (const note of notes) console.log(`  ok  ${note}`);

if (failures.length > 0) {
  console.error(
    `\nFAIL: a deployed function is not reachable as it must be (${failures.length}):\n`,
  );
  for (const failure of failures) console.error(`  - ${failure}\n`);
  process.exit(1);
}

console.log('\nevery browser-facing callable answers a preflight, and every internal one refuses.');
