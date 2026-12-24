/**
 * Seed the emulator suite with the Cobalt-like project the e2e suite starts from.
 *
 *   pnpm emulators --project demo-locapush   # in one terminal (the demo- id is required, see below)
 *   pnpm seed:cobalt                    # in another
 *   pnpm test:e2e             # starts its own emulators, runs this, then Playwright
 *
 * WHAT IT LEAVES BEHIND, and every piece of it went through the shipped code path rather than a
 * hand-written document where one exists:
 *
 *   - a Google account `golden@locapush.com` in the Auth emulator (the allowed domain), signed in
 *     through the emulator's own `signInWithIdp`, exactly what the sign-in popup does;
 *   - `projects/cobalt` with that account as a LEGACY admin member (`memberUids` AND
 *     `members/{uid}`, which have to move together — see `scripts/seed.mjs`), i.e. exactly the
 *     shape production had before the workspace bootstrap;
 *   - then `scripts/bootstrap-workspace.mjs`'s own `bootstrapWorkspace` with `apply`, the code
 *     production runs before the Item 1 rules deploy: it creates `workspaces/operator`, makes the
 *     account its Owner and files `projects/cobalt` under it. Since Item 1 that workspace
 *     membership is the ONLY thing that gives the account access (the legacy document grants
 *     nothing), so every e2e golden path also proves the bootstrap restores access;
 *   - the 50 keys of `scripts/fixtures/cobalt.mjs`;
 *   - releases v1, v2 and v3, each published by calling the REAL `publishRelease` callable in the
 *     Functions emulator, so the version documents, the bundle files in the Storage emulator and
 *     the manifest are whatever the publisher writes, not what this script imagines it writes.
 *
 * IDEMPOTENT. A second run signs the same account in (the Google `sub` is fixed), re-asserts the
 * membership, and publishes only the versions that are missing — `publishedVersion` is read back
 * and the loop resumes after it. On a fully seeded project it writes nothing else, so running it
 * twice leaves exactly what running it once did. It never deletes anything: a project the e2e suite
 * has since published v4 and v5 into is left as it is.
 *
 * EMULATOR ONLY, TWICE OVER. It refuses to run without FIRESTORE_EMULATOR_HOST and
 * FIREBASE_AUTH_EMULATOR_HOST, and it refuses any project id that does not start with `demo-`,
 * which is the prefix that makes the emulators refuse to reach real Google services at all.
 */
import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { bootstrapWorkspace, writeCount } from './bootstrap-workspace.mjs';
import {
  COBALT_PROJECT,
  COBALT_PROJECT_ID,
  COBALT_STAGES,
  COBALT_USER,
  cobaltKeys,
} from './fixtures/cobalt.mjs';

const PROJECT = process.env.GCLOUD_PROJECT ?? 'demo-locapush';
const REGION = 'europe-west1';

function fail(message) {
  console.error(`seed:cobalt refused: ${message}`);
  process.exit(1);
}

if (!PROJECT.startsWith('demo-')) {
  fail(
    `GCLOUD_PROJECT is "${PROJECT}". Only a demo- project id is allowed, so no real service is reachable.`,
  );
}
for (const name of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
  if ((process.env[name] ?? '') === '') {
    fail(`${name} is not set. Start the emulators and run this through \`pnpm seed:cobalt\`.`);
  }
}

/**
 * Where the Functions emulator is. The emulator hub knows; `emulators:exec` exports its address.
 * Without a hub, TMS_FUNCTIONS_EMULATOR_HOST or the default port.
 */
async function functionsHost() {
  if (process.env.TMS_FUNCTIONS_EMULATOR_HOST) return process.env.TMS_FUNCTIONS_EMULATOR_HOST;
  const hub = process.env.FIREBASE_EMULATOR_HUB;
  if (hub) {
    const response = await fetch(`http://${hub}/emulators`);
    if (response.ok) {
      const body = await response.json();
      if (body.functions) return `${body.functions.host}:${String(body.functions.port)}`;
    }
  }
  return '127.0.0.1:5001';
}

/** Sign the seeded Google account in through the Auth emulator, creating it on first use. */
async function signInSeedUser() {
  const claims = {
    sub: COBALT_USER.googleSub,
    email: COBALT_USER.email,
    email_verified: true,
    name: COBALT_USER.displayName,
  };
  const response = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=fake-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestUri: 'http://localhost',
        // The Auth emulator accepts an UNSIGNED id token: the claims as plain JSON. This is the
        // same body its own sign-in popup posts when a person picks an account.
        postBody: `id_token=${encodeURIComponent(JSON.stringify(claims))}&providerId=google.com`,
        returnSecureToken: true,
      }),
    },
  );
  if (!response.ok) fail(`the Auth emulator refused the sign-in: ${await response.text()}`);
  const body = await response.json();
  return { uid: body.localId, idToken: body.idToken };
}

/** Call a callable over HTTP the way the Firebase client SDK does. */
async function callCallable(host, name, idToken, data) {
  const response = await fetch(`http://${host}/${PROJECT}/${REGION}/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ data }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.error) {
    fail(`${name} failed (${String(response.status)}): ${JSON.stringify(body.error ?? body)}`);
  }
  return body.result;
}

/** The part of a key document the fixture owns, for comparing what is stored with what it wants. */
function content(key) {
  const { name, namespace, description, tags, type, placeholders, translations, status } = key;
  return JSON.stringify({
    name,
    namespace,
    description,
    tags,
    type,
    placeholders,
    translations,
    status,
  });
}

initializeApp({ projectId: PROJECT });
const db = getFirestore();
const projectRef = db.doc(`projects/${COBALT_PROJECT_ID}`);

const user = await signInSeedUser();
const host = await functionsHost();

const existing = await projectRef.get();
if (!existing.exists) {
  await projectRef.set({
    ...COBALT_PROJECT,
    memberUids: [user.uid],
    keyCount: 0,
    publishedVersion: 0,
    draftDirty: false,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
} else {
  await projectRef.update({ memberUids: FieldValue.arrayUnion(user.uid) });
}
await projectRef
  .collection('members')
  .doc(user.uid)
  .set({ role: 'admin', email: COBALT_USER.email }, { merge: true });

// Item 1: access is the workspace membership. The production bootstrap, applied to the
// production-shaped project above; a re-run plans zero writes.
const plan = await bootstrapWorkspace(db, { apply: true, now: new Date() });
if (plan.ownerUnresolved) fail('the workspace bootstrap could not determine an owner');
console.log(`  workspace ${plan.workspaceId}: ${String(writeCount(plan))} bootstrap write(s)`);

const published = (await projectRef.get()).get('publishedVersion') ?? 0;
let wrote = 0;
for (let stage = published + 1; stage <= COBALT_STAGES; stage += 1) {
  const keys = cobaltKeys(stage);
  const stored = new Map(
    (await projectRef.collection('keys').get()).docs.map((doc) => [doc.id, doc.data()]),
  );
  const batch = db.batch();
  for (const key of keys) {
    const before = stored.get(key.name);
    if (before !== undefined && content(before) === content(key)) continue;
    // `dirty` is what tells the publisher (and the Publish screen) that a key changed since the
    // last release; a key this stage did not touch is left exactly as the last publish left it.
    batch.set(projectRef.collection('keys').doc(key.name), {
      ...key,
      dirty: true,
      updatedBy: user.uid,
      sourceUpdatedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    wrote += 1;
  }
  batch.update(projectRef, {
    keyCount: keys.length,
    draftDirty: true,
    updatedAt: FieldValue.serverTimestamp(),
  });
  await batch.commit();

  const outcome = await callCallable(host, 'publishRelease', user.idToken, {
    projectId: COBALT_PROJECT_ID,
    note: `Seed v${String(stage)}`,
  });
  if (outcome?.version !== stage) {
    fail(`publishing stage ${String(stage)} produced version ${String(outcome?.version)}`);
  }
  console.log(`  published v${String(stage)}: ${String(outcome.keyCount)} keys`);
}

const final = await projectRef.get();
console.log(
  `Seeded projects/${COBALT_PROJECT_ID} in ${PROJECT}: ${String(final.get('keyCount'))} keys, ` +
    `v${String(final.get('publishedVersion'))} live, ${String(wrote)} key writes this run.` +
    `\nSign in as ${COBALT_USER.email} (uid ${user.uid}).`,
);
process.exit(0);
