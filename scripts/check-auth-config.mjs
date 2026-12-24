/**
 * Prove that PRODUCTION Firebase Auth can actually start a Google sign-in.
 *
 * WHY THIS EXISTS, measured on 14 September 2026. The panel was deployed to
 * https://__FIREBASE_PROJECT_ID__.web.app and the first click on "Sign in with Google"
 * returned `Firebase: Error (auth/configuration-not-found)`. Google had never
 * been enabled as a sign-in provider on the production project. The M0
 * checkpoint had "proved" sign-in against the Auth EMULATOR, which does not
 * enforce provider configuration at all, and nothing in this repo had ever
 * asked production the question.
 *
 * THE EMULATOR CANNOT ANSWER IT, and that is measured rather than assumed --
 * both halves, against `firebase emulators:start --only auth` on 2026-09-14:
 *
 *   - `accounts:signInWithIdp` with a HAND-WRITTEN fake id_token and
 *     `providerId=google.com`, with nothing configured anywhere, answered
 *     HTTP 200 and minted a full session: `isNewUser: true`, a real `localId`,
 *     an `idToken`, and `oauthAccessToken: FirebaseAuthEmulatorFakeAccessToken_google.com`.
 *     That is the call the integration suite makes. It passes on an empty
 *     project.
 *   - `accounts:createAuthUri` -- the call this script makes -- answered
 *     HTTP 501 `Sign-in with IDP is not yet supported`. The emulator does not
 *     implement the question, so it can neither confirm nor falsify it.
 *
 * WHAT THIS SCRIPT ASKS INSTEAD. `accounts:createAuthUri` is the FIRST
 * server-side step of a real browser `signInWithPopup`: the client asks
 * production Identity Toolkit to build the Google OAuth URL, and Identity
 * Toolkit can only build it if a Google provider config with an OAuth client id
 * exists on the project. Measured both ways on 2026-09-14:
 *
 *   | project           | Google provider | answer                                        |
 *   | ----------------- | --------------- | --------------------------------------------- |
 *   | another-project  | enabled         | HTTP 200, authUri at accounts.google.com       |
 *   | __FIREBASE_PROJECT_ID__       | NOT enabled     | HTTP 400, OPERATION_NOT_ALLOWED                |
 *
 * The disabled case is the same configuration fact the browser reported as
 * `auth/configuration-not-found`.
 *
 * A REAL SIGN-IN CANNOT BE AUTOMATED and this does not pretend to be one.
 * Completing the flow needs Google's own consent screen, a real @locapush.com
 * password and its second factor, in a real browser, and any credential that
 * could automate it would be a far worse thing to own than the bug it catches.
 * So this proves the CONFIGURATION -- the half that was missing, and the half
 * no emulator can see. It does not prove that a given human can sign in, and it
 * says nothing about the domain restriction, which lives in `firestore.rules`
 * and in `ALLOWED_EMAIL_DOMAIN` and is tested there.
 *
 * IT NEEDS NO CREDENTIALS. Every request below carries the panel's public web
 * API key and nothing else -- the same key the browser ships, read off the
 * deployed site. There is no service account, no token, and nothing to leak, so
 * this runs anywhere, including from a machine whose `gcloud` cannot refresh.
 *
 * THE CONTROLS ARE THE POINT. Four of the checks below exist so that a PASS
 * cannot happen for the wrong reason:
 *
 *   - the config is read from the LIVE site, not from `apps/panel/.env`, so a
 *     green result is about what is actually deployed;
 *   - the served BUNDLE must contain that same API key, or the site is running
 *     a different configuration from the one just probed;
 *   - a provider that is deliberately NOT enabled must be REFUSED, or the
 *     endpoint is not discriminating and the google.com pass means nothing;
 *   - the authorized-domain list must contain the origin being tested, which is
 *     the other half of the prerequisite and fails with the same browser error.
 */
import {
  PRODUCTION_HOSTING_ORIGIN,
  PRODUCTION_PROJECT_ID,
} from '../packages/shared/src/deployment.ts';

const DEFAULT_ORIGIN = PRODUCTION_HOSTING_ORIGIN;
const EXPECTED_PROJECT_ID = PRODUCTION_PROJECT_ID;

/** The provider the panel signs in with. `apps/panel/src/auth/AuthProvider.tsx`. */
const REQUIRED_PROVIDER = 'google.com';

/**
 * A provider that must stay DISABLED, used as the negative control.
 *
 * If this one ever comes back with an authUri, the control has stopped being a
 * control -- either somebody enabled Facebook, or the endpoint answers every
 * provider the same way. Both make the google.com result meaningless, so this
 * script fails loudly rather than reporting a pass it cannot justify. If
 * Facebook is ever genuinely enabled here, change this to another provider that
 * is not, rather than deleting the check.
 */
const CONTROL_PROVIDER = 'facebook.com';

const IDENTITY_TOOLKIT = 'https://identitytoolkit.googleapis.com/v1';

const origin = (process.argv[2] ?? process.env.TMS_ORIGIN ?? DEFAULT_ORIGIN).replace(/\/$/, '');

const failures = [];
const notes = [];

function fail(message) {
  failures.push(message);
}

async function getText(url) {
  const response = await fetch(url);
  return { status: response.status, text: await response.text() };
}

async function getJson(url) {
  const { status, text } = await getText(url);
  try {
    return { status, body: JSON.parse(text) };
  } catch {
    return { status, body: undefined, text };
  }
}

async function createAuthUri(apiKey, providerId) {
  const response = await fetch(`${IDENTITY_TOOLKIT}/accounts:createAuthUri?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ providerId, continueUri: `${origin}/__/auth/handler` }),
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return { status: response.status, body, text };
}

// ---------------------------------------------------------------------------
// 1. The configuration the LIVE site is serving.
//
// `/__/firebase/init.json` is written by Firebase Hosting from the project's own
// web app registration, so it cannot drift from the project the way a checked-in
// .env can. Reading it here rather than `apps/panel/.env` is what makes every
// check below a statement about production.
// ---------------------------------------------------------------------------

const init = await getJson(`${origin}/__/firebase/init.json`);

if (init.status !== 200 || init.body === undefined) {
  console.error(
    `FAIL: ${origin}/__/firebase/init.json answered HTTP ${init.status} and no JSON. ` +
      'Either nothing is deployed at this origin or it is not Firebase Hosting. ' +
      'Nothing below could have been measured, so this is fatal rather than a finding.',
  );
  process.exit(1);
}

const { apiKey, authDomain, projectId } = init.body;

if (typeof apiKey !== 'string' || apiKey === '' || typeof authDomain !== 'string') {
  console.error(
    `FAIL: ${origin}/__/firebase/init.json carries no apiKey/authDomain. ` +
      `Got: ${JSON.stringify(init.body)}`,
  );
  process.exit(1);
}

if (projectId !== EXPECTED_PROJECT_ID) {
  fail(
    `${origin} serves project ${JSON.stringify(projectId)}, not ` +
      `${JSON.stringify(EXPECTED_PROJECT_ID)}. Every check below asked a different project.`,
  );
}

notes.push(`origin ${origin} serves project ${projectId} (authDomain ${authDomain})`);

// ---------------------------------------------------------------------------
// 2. FRESHNESS CONTROL: the served bundle uses the key that was just probed.
//
// init.json comes from Hosting's project metadata; the JavaScript that actually
// runs comes from `apps/panel/dist`, built from `apps/panel/.env`. Those are two
// different sources for one value. If they disagree, the browser is signing in
// against a project this script never looked at -- which is precisely the class
// of gap that produced the incident this file is named after.
// ---------------------------------------------------------------------------

// app.html is the panel; `/` is the public landing page and loads no bundle.
const index = await getText(`${origin}/app.html`);
const assets = [...index.text.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);

if (assets.length === 0) {
  fail(
    `no /assets/*.js script tag in ${origin}/app.html -- the emitted bundle could not be read, so the ` +
      'API key the panel actually uses was never compared with the one probed below.',
  );
} else {
  let found = false;
  for (const asset of assets) {
    const { text } = await getText(`${origin}${asset}`);
    if (text.includes(apiKey)) {
      found = true;
      notes.push(`served bundle ${asset} carries the same API key as init.json`);
      break;
    }
  }
  if (!found) {
    fail(
      `none of the served bundles (${assets.join(', ')}) contains the API key from init.json. ` +
        'The deployed panel is configured for a different project than the one probed here.',
    );
  }
}

// ---------------------------------------------------------------------------
// 3. NEGATIVE CONTROL: a provider that is not enabled must be refused.
// ---------------------------------------------------------------------------

const control = await createAuthUri(apiKey, CONTROL_PROVIDER);
const controlRefused = control.status === 400 && control.text.includes('OPERATION_NOT_ALLOWED');

if (!controlRefused) {
  fail(
    `the negative control did not behave like a control: ${CONTROL_PROVIDER} answered HTTP ` +
      `${control.status} instead of 400 OPERATION_NOT_ALLOWED. ` +
      `Body: ${control.text.slice(0, 300)}. Until this is a refusal, a PASS on ` +
      `${REQUIRED_PROVIDER} proves nothing -- see CONTROL_PROVIDER in this file.`,
  );
} else {
  notes.push(
    `negative control: ${CONTROL_PROVIDER} refused with OPERATION_NOT_ALLOWED, as it must`,
  );
}

// ---------------------------------------------------------------------------
// 4. THE MEASUREMENT: production can build a Google sign-in URL.
// ---------------------------------------------------------------------------

const google = await createAuthUri(apiKey, REQUIRED_PROVIDER);
const authUri = typeof google.body?.authUri === 'string' ? google.body.authUri : undefined;

if (google.status === 200 && authUri !== undefined && authUri.includes('accounts.google.com')) {
  notes.push(
    `${REQUIRED_PROVIDER} is configured: production returned an accounts.google.com authUri`,
  );
} else if (google.text.includes('OPERATION_NOT_ALLOWED')) {
  fail(
    `${REQUIRED_PROVIDER} IS NOT ENABLED on ${projectId}. Production refused to build the ` +
      'sign-in URL with OPERATION_NOT_ALLOWED, which is the browser’s ' +
      'auth/configuration-not-found. Nobody can sign in to the panel. ' +
      `Fix: Firebase console → Authentication → Sign-in method → ${REQUIRED_PROVIDER} → Enable ` +
      `(docs/SELF-HOSTING.md, step 1). https://console.firebase.google.com/project/${projectId}/authentication/providers`,
  );
} else {
  fail(
    `${REQUIRED_PROVIDER} probe answered HTTP ${google.status} with neither an authUri nor ` +
      `OPERATION_NOT_ALLOWED, so the provider state is UNKNOWN, not good. ` +
      `Body: ${google.text.slice(0, 300)}`,
  );
}

// ---------------------------------------------------------------------------
// 5. The authorized-domain list, which fails with the same browser error.
//
// A provider that is enabled still cannot sign in from a domain Identity
// Toolkit does not recognise: the handler refuses the redirect. This is public
// on the same key, so it costs one request.
// ---------------------------------------------------------------------------

const projectConfig = await getJson(`${IDENTITY_TOOLKIT}/projects?key=${apiKey}`);
const authorized = projectConfig.body?.authorizedDomains;

if (!Array.isArray(authorized)) {
  fail(
    `could not read the authorized-domain list (HTTP ${projectConfig.status}): ` +
      `${JSON.stringify(projectConfig.body ?? projectConfig.text).slice(0, 300)}`,
  );
} else {
  const originHost = new URL(origin).hostname;
  for (const host of new Set([originHost, authDomain])) {
    if (authorized.includes(host)) continue;
    fail(
      `${host} is NOT in the authorized-domain list [${authorized.join(', ')}]. ` +
        'Sign-in from that origin is refused even with the provider enabled. ' +
        `Fix: Firebase console → Authentication → Settings → Authorized domains. ` +
        `https://console.firebase.google.com/project/${projectId}/authentication/settings`,
    );
  }
  notes.push(`authorized domains: ${authorized.join(', ')}`);
}

// ---------------------------------------------------------------------------

for (const note of notes) console.log(`  ok  ${note}`);

if (failures.length > 0) {
  console.error(`\nFAIL: production auth configuration is not usable (${failures.length}):\n`);
  for (const failure of failures) console.error(`  - ${failure}\n`);
  process.exit(1);
}

console.log('\nproduction auth configuration is usable: a browser can start a Google sign-in.');
