/**
 * Create the "Operator" workspace and attach every existing project and member to it (redesign
 * brief M2 item 3). IDEMPOTENT, and DRY-RUN BY DEFAULT.
 *
 *   # against the emulator (FIRESTORE_EMULATOR_HOST set): print the plan, then write it
 *   node scripts/bootstrap-workspace.mjs
 *   node scripts/bootstrap-workspace.mjs --apply
 *
 *   # against a real project -- THE OWNER RUNS THIS, NOBODY ELSE. Application Default Credentials.
 *   node scripts/bootstrap-workspace.mjs --project __FIREBASE_PROJECT_ID__            # dry run
 *   node scripts/bootstrap-workspace.mjs --project __FIREBASE_PROJECT_ID__ --apply    # writes
 *
 *   # a new deployment has no project to take an owner from: name one who has signed in to the panel
 *   node scripts/bootstrap-workspace.mjs --project __FIREBASE_PROJECT_ID__ --owner you@example.com --apply
 *
 * WHAT IT DOES, all additive (brief section 2.2: nothing is renamed or deleted):
 *   1. `workspaces/operator` {name, slug, createdAt, createdBy, memberUids} -- created if absent;
 *      if present only `memberUids` grows, nothing else is touched.
 *   2. Every hand-added legacy member (`projects/{id}/members/{uid}`, any project) gets
 *      `workspaces/operator/members/{uid}` as ADMIN -- except the creator of the EARLIEST project
 *      (by `createdAt`, its `memberUids[0]`, which `createProject` always writes as the creator),
 *      who becomes OWNER. An existing workspace membership is NEVER changed: a role somebody set
 *      after the first run survives every later run.
 *   3. Every project without a `workspaceId` gets `workspaceId: 'operator'`. A project already in a
 *      DIFFERENT workspace is reported and left alone.
 *   4. With `--owner`, and only while the workspace has no owner: that person becomes it, and their
 *      email domain is added to `config/auth.allowedDomains`, or they could not sign in.
 *   The legacy member documents are NOT touched. Since Item 1 they grant NOTHING (the rules and
 *   the callables read only the workspace membership), so this script is what carries every
 *   legacy member's access across: it must have been APPLIED before the Item 1 rules deploy, or
 *   every user it has not reached is locked out. docs/DEPLOY-ITEM1.md is the sequence.
 *
 * IDEMPOTENT: a second run plans zero writes; `functions/test/__integration__/
 * bootstrap-workspace.test.ts` runs it twice against the emulator and compares every document.
 *
 * WHY .mjs AND NOT scripts/bootstrapWorkspace.ts as the brief names it: every script in this repo
 * is a plain-node `.mjs` (kebab-case), and a `.ts` here would need a loader or a build step the
 * repo does not have. Recorded in docs/DECISIONS.md.
 */
import { pathToFileURL } from 'node:url';
import {
  OPERATOR_EMAIL_DOMAIN,
  OPERATOR_NAME,
  OPERATOR_WORKSPACE_ID,
} from '../packages/shared/src/deployment.ts';

/** Must equal DEFAULT_WORKSPACE_ID in packages/shared/src/workspaces.ts (asserted by the test). */
export const WORKSPACE_ID = OPERATOR_WORKSPACE_ID;
export const WORKSPACE_NAME = OPERATOR_NAME;

/** Firestore commits at most 500 writes per batch; stay clear of it. */
const BATCH_LIMIT = 450;

function millisOf(value) {
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  if (value && typeof value.seconds === 'number') return value.seconds * 1000;
  return Number.POSITIVE_INFINITY;
}

/**
 * Read everything and decide every write, without writing.
 *
 * @param {import('firebase-admin/firestore').Firestore} db
 * @param {{ now: Date, workspaceId?: string, name?: string, owner?: { uid: string, email: string } }} options
 */
export async function planBootstrap(db, options) {
  const workspaceId = options.workspaceId ?? WORKSPACE_ID;
  const name = options.name ?? WORKSPACE_NAME;
  const wsRef = db.doc(`workspaces/${workspaceId}`);
  const [wsSnap, wsMembersSnap, projectsSnap, authSnap] = await Promise.all([
    wsRef.get(),
    wsRef.collection('members').get(),
    db.collection('projects').get(),
    db.doc('config/auth').get(),
  ]);

  const existingMembers = new Map(wsMembersSnap.docs.map((d) => [d.id, d.data()]));
  const hasOwner = [...existingMembers.values()].some((m) => m.role === 'owner');

  /** uid -> email, from the first legacy document that names it (projects in id order). */
  const legacy = new Map();
  const projects = [...projectsSnap.docs].sort((a, b) => a.id.localeCompare(b.id));
  const projectUpdates = [];
  const conflicts = [];
  for (const project of projects) {
    const members = await project.ref.collection('members').get();
    for (const member of [...members.docs].sort((a, b) => a.id.localeCompare(b.id))) {
      if (!legacy.has(member.id)) {
        const email = member.get('email');
        legacy.set(member.id, typeof email === 'string' ? email.toLowerCase() : '');
      }
    }
    const current = project.get('workspaceId');
    if (current === undefined || current === null || current === '') {
      projectUpdates.push(project.id);
    } else if (current !== workspaceId) {
      conflicts.push({ projectId: project.id, workspaceId: current });
    }
  }

  // The Owner, if the workspace has none yet: the one named, else the creator of the earliest project.
  const named = hasOwner ? undefined : options.owner;
  if (named !== undefined) legacy.set(named.uid, named.email.toLowerCase());
  let ownerUid = named?.uid;
  if (!hasOwner && named === undefined) {
    const byAge = [...projects].sort(
      (a, b) =>
        millisOf(a.get('createdAt')) - millisOf(b.get('createdAt')) || a.id.localeCompare(b.id),
    );
    for (const project of byAge) {
      const creator = (project.get('memberUids') ?? [])[0];
      if (typeof creator === 'string' && legacy.has(creator)) {
        ownerUid = creator;
        break;
      }
    }
  }

  const memberCreates = [];
  for (const [uid, email] of [...legacy.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (existingMembers.has(uid)) continue;
    memberCreates.push({ uid, email, role: uid === ownerUid ? 'owner' : 'admin' });
  }
  // An owner already in the workspace as a non-owner is NOT promoted: existing memberships are
  // never changed. Report it instead.
  const ownerUnresolved = !hasOwner && (ownerUid === undefined || existingMembers.has(ownerUid));

  // Only for an owner this run adds: the rules admit nobody whose domain is not listed.
  const domain = memberCreates
    .find((m) => m.uid === named?.uid)
    ?.email.split('@')
    .at(-1);
  const listed = authSnap.get('allowedDomains') ?? [];
  const allowedDomains =
    domain === undefined || domain === OPERATOR_EMAIL_DOMAIN || listed.includes(domain)
      ? undefined
      : [...listed, domain];

  const existingUids = wsSnap.exists ? (wsSnap.get('memberUids') ?? []) : [];
  const wantedUids = [...existingUids];
  for (const uid of [...existingMembers.keys(), ...memberCreates.map((m) => m.uid)].sort()) {
    if (!wantedUids.includes(uid)) wantedUids.push(uid);
  }

  return {
    workspaceId,
    name,
    now: options.now,
    createWorkspace: !wsSnap.exists,
    ownerUid,
    ownerUnresolved,
    ownerIgnored: hasOwner && options.owner !== undefined,
    allowedDomains,
    memberUids: wantedUids,
    memberUidsChanged: wsSnap.exists && wantedUids.length !== existingUids.length,
    memberCreates,
    projectUpdates,
    conflicts,
  };
}

/** How many documents a plan writes. Zero means the database is already bootstrapped. */
export function writeCount(plan) {
  return (
    (plan.createWorkspace || plan.memberUidsChanged ? 1 : 0) +
    (plan.allowedDomains === undefined ? 0 : 1) +
    plan.memberCreates.length +
    plan.projectUpdates.length
  );
}

/**
 * Plan, and with `apply: true` write the plan. Returns the plan either way.
 *
 * The workspace document and every new membership are committed TOGETHER (one batch while they fit)
 * so `memberUids` never names a uid without a membership document or the other way round.
 *
 * @param {import('firebase-admin/firestore').Firestore} db
 * @param {{ apply: boolean, now: Date, workspaceId?: string, name?: string, owner?: { uid: string, email: string } }} options
 */
export async function bootstrapWorkspace(db, options) {
  const plan = await planBootstrap(db, options);
  if (!options.apply || writeCount(plan) === 0) return plan;
  if (plan.createWorkspace && plan.ownerUnresolved) {
    throw new Error(
      'Refusing to create the workspace: no owner could be determined (no project names a ' +
        'creator who holds a membership document). Name one with --owner <email>. Nothing was written.',
    );
  }
  if (plan.memberCreates.length + 1 > BATCH_LIMIT) {
    throw new Error(
      `Refusing: ${plan.memberCreates.length} memberships would not fit one batch with the ` +
        'workspace document. Nothing was written.',
    );
  }
  // A plain Date: the Admin SDK stores it as a Timestamp, and it keeps this module free of a second
  // firebase-admin instance when a test imports it from another package.
  const at = plan.now;
  const wsRef = db.doc(`workspaces/${plan.workspaceId}`);

  const batch = db.batch();
  if (plan.createWorkspace) {
    batch.create(wsRef, {
      name: plan.name,
      slug: plan.workspaceId,
      createdAt: at,
      createdBy: plan.ownerUid,
      memberUids: plan.memberUids,
    });
  } else if (plan.memberUidsChanged) {
    batch.update(wsRef, { memberUids: plan.memberUids });
  }
  for (const member of plan.memberCreates) {
    batch.create(wsRef.collection('members').doc(member.uid), {
      role: member.role,
      locales: [],
      invitedBy: null,
      joinedAt: at,
      lastActiveAt: null,
      email: member.email,
    });
  }
  if (plan.allowedDomains !== undefined) {
    batch.set(db.doc('config/auth'), { allowedDomains: plan.allowedDomains }, { merge: true });
  }
  await batch.commit();

  for (let i = 0; i < plan.projectUpdates.length; i += BATCH_LIMIT) {
    const chunk = db.batch();
    for (const projectId of plan.projectUpdates.slice(i, i + BATCH_LIMIT)) {
      chunk.update(db.doc(`projects/${projectId}`), { workspaceId: plan.workspaceId });
    }
    await chunk.commit();
  }
  return plan;
}

function describePlan(plan, apply) {
  const lines = [
    `${apply ? 'APPLYING' : 'DRY RUN (pass --apply to write)'} -- workspace ${plan.workspaceId}`,
    plan.createWorkspace
      ? `  create workspaces/${plan.workspaceId} ("${plan.name}"), owner ${plan.ownerUid ?? '(none!)'}`
      : `  workspace exists${plan.memberUidsChanged ? '; memberUids grows' : ''}`,
    ...plan.memberCreates.map((m) => `  + member ${m.uid} <${m.email}> as ${m.role}`),
    ...plan.projectUpdates.map((p) => `  ~ project ${p}: workspaceId = ${plan.workspaceId}`),
    ...plan.conflicts.map(
      (c) => `  ! project ${c.projectId} already belongs to ${c.workspaceId}; left alone`,
    ),
  ];
  if (plan.allowedDomains !== undefined) {
    lines.push(
      `  ~ config/auth: everyone with a ${plan.allowedDomains.at(-1)} address may sign in; they see nothing until invited`,
    );
  }
  if (plan.ownerIgnored)
    lines.push('  ! the workspace already has an owner; --owner changed nothing');
  if (plan.ownerUnresolved) {
    lines.push(
      plan.ownerUid === undefined
        ? '  ! no owner could be determined; name one with --owner <email>'
        : `  ! no owner: ${plan.ownerUid} is already a member with another role, which this never changes`,
    );
  }
  lines.push(`  ${writeCount(plan)} document write(s)`);
  return lines.join('\n');
}

/** The account behind `--owner`, which exists once that person has signed in to the panel. */
async function findUser(app, email) {
  if (email === undefined || email.startsWith('--')) {
    throw new Error('--owner needs an email address.');
  }
  const { getAuth } = await import('firebase-admin/auth');
  const user = await getAuth(app)
    .getUserByEmail(email)
    .catch((error) => {
      if (error.code !== 'auth/user-not-found') throw error;
    });
  if (user === undefined) {
    throw new Error(
      `${email} has no account yet. Sign in to the panel with it once, then run this again.`,
    );
  }
  return { uid: user.uid, email: user.email };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const projectFlag = args.indexOf('--project');
  const projectId = projectFlag === -1 ? undefined : args[projectFlag + 1];
  const emulator = process.env.FIRESTORE_EMULATOR_HOST;
  if (!emulator && !projectId) {
    console.error(
      'Refusing to run: FIRESTORE_EMULATOR_HOST is not set and no --project was given.\n' +
        'Against a real project, name it explicitly: --project <id>. That is the owner’s call only.',
    );
    process.exit(1);
  }
  const { initializeApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const app = initializeApp({
    projectId: projectId ?? process.env.GCLOUD_PROJECT ?? 'demo-locapush',
  });
  console.log(
    emulator
      ? `Target: EMULATOR ${emulator}, project ${app.options.projectId}`
      : `Target: REAL PROJECT ${app.options.projectId} (Application Default Credentials)`,
  );
  const ownerFlag = args.indexOf('--owner');
  const owner = ownerFlag === -1 ? undefined : await findUser(app, args[ownerFlag + 1]);
  const plan = await bootstrapWorkspace(getFirestore(app), { apply, now: new Date(), owner });
  console.log(describePlan(plan, apply));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
