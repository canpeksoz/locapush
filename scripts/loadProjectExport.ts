/**
 * Seed a {@link ProjectExport} (written by `scripts/exportProjectReadOnly.ts`) into the EMULATOR.
 *
 *   node scripts/loadProjectExport.ts local-exports/<id>.json --as-uid <emulator uid> [--project-id <id>]
 *
 * EMULATOR ONLY: refuses without FIRESTORE_EMULATOR_HOST and a `demo-` GCLOUD_PROJECT, the same two
 * guards `scripts/seed-cobalt.mjs` uses. The e2e spec `e2e/v2-cold-load-real.spec.ts` imports
 * {@link loadProjectExport} directly.
 *
 * WHAT IT WRITES. The project under `projectId` (default: the exported id), every key, the
 * pseudonymised members and the releases, exactly as exported, plus what lets `asUid` (the
 * emulator account the measurement signs in as) open it: `asUid` is added as an admin to
 * `memberUids` and `members/`, and, since Item 1 made workspace membership the ONLY access, the
 * project is filed under a workspace in which `asUid` holds a role. An export with no
 * `workspaceId` (taken before the production bootstrap, Item 8 #4) is filed under `operator`, where
 * that bootstrap put Cobalt (CHANGELOG, "Production deploy (2026-11-06)"); `asUid` becomes an admin
 * there unless it already holds a role. Nothing else is altered.
 *
 * MEASURED, M7 gate 2026-11-09: without the workspace, the Keys page on the loaded copy read
 * "Keys could not be loaded" (the rules refuse a project outside every workspace).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { decodeValue, EXPORT_FORMAT, type ProjectExport } from './exportProjectReadOnly.ts';
import { OPERATOR_WORKSPACE_ID } from '../packages/shared/src/deployment.ts';

export function readExport(file: string): ProjectExport {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  const format = JSON.stringify(parsed.format);
  if (parsed.format !== EXPORT_FORMAT) {
    throw new Error(`${file} is not a ${EXPORT_FORMAT} file (format: ${format})`);
  }
  return parsed as unknown as ProjectExport;
}

export function assertEmulator(env: Readonly<Record<string, string | undefined>>): void {
  if ((env.FIRESTORE_EMULATOR_HOST ?? '') === '') {
    throw new Error(
      'loadProjectExport writes only to the Firestore emulator: FIRESTORE_EMULATOR_HOST is not set.',
    );
  }
  const project = env.GCLOUD_PROJECT ?? '';
  if (!project.startsWith('demo-')) {
    throw new Error(`loadProjectExport needs a demo- GCLOUD_PROJECT; got "${project}".`);
  }
}

/** `DEFAULT_WORKSPACE_ID` in `@locapush/shared`, spelled out: this script runs on plain `node`. */
const DEFAULT_WORKSPACE = OPERATOR_WORKSPACE_ID;

export async function loadProjectExport(
  db: Firestore,
  exported: ProjectExport,
  options: { asUid: string; asEmail: string; projectId?: string },
): Promise<{ projectId: string; keys: number; releases: number }> {
  assertEmulator(process.env);
  const projectId = options.projectId ?? exported.source.projectId;
  const projectRef = db.collection('projects').doc(projectId);
  const project = decodeValue(exported.project) as Record<string, unknown>;
  const memberUids = Array.isArray(project.memberUids) ? (project.memberUids as string[]) : [];
  const workspaceId =
    typeof project.workspaceId === 'string' ? project.workspaceId : DEFAULT_WORKSPACE;
  await projectRef.set({
    ...project,
    workspaceId,
    memberUids: [...memberUids.filter((uid) => uid !== options.asUid), options.asUid],
  });
  const workspaceRef = db.doc(`workspaces/${workspaceId}`);
  if ((await workspaceRef.get()).exists) {
    await workspaceRef.update({ memberUids: FieldValue.arrayUnion(options.asUid) });
  } else {
    await workspaceRef.set({
      name: workspaceId,
      slug: workspaceId,
      createdAt: new Date(),
      createdBy: options.asUid,
      memberUids: [options.asUid],
    });
  }
  const memberRef = workspaceRef.collection('members').doc(options.asUid);
  if (!(await memberRef.get()).exists) {
    await memberRef.set({
      role: 'admin',
      locales: [],
      invitedBy: null,
      joinedAt: new Date(),
      lastActiveAt: null,
      email: options.asEmail,
    });
  }
  const writes: [string, string, Record<string, unknown>][] = [
    ...exported.members.map((m): [string, string, Record<string, unknown>] => [
      'members',
      m.id,
      m.data,
    ]),
    ['members', options.asUid, { role: 'admin', email: options.asEmail }],
    ...exported.keys.map((k): [string, string, Record<string, unknown>] => ['keys', k.id, k.data]),
    ...exported.releases.map((r): [string, string, Record<string, unknown>] => [
      'releases',
      r.id,
      r.data,
    ]),
  ];
  for (let start = 0; start < writes.length; start += 500) {
    const batch = db.batch();
    for (const [collection, id, data] of writes.slice(start, start + 500)) {
      batch.set(
        projectRef.collection(collection).doc(id),
        decodeValue(data) as Record<string, unknown>,
      );
    }
    await batch.commit();
  }
  return { projectId, keys: exported.keys.length, releases: exported.releases.length };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const file = args[0];
  const flag = (name: string): string | undefined => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  const asUid = flag('--as-uid');
  if (file === undefined || asUid === undefined) {
    throw new Error(
      'usage: node scripts/loadProjectExport.ts <export.json> --as-uid <uid> [--project-id <id>]',
    );
  }
  assertEmulator(process.env);
  const { initializeApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const app = initializeApp({ projectId: process.env.GCLOUD_PROJECT ?? '' }, 'load-export');
  const projectId = flag('--project-id');
  const result = await loadProjectExport(getFirestore(app), readExport(resolve(file)), {
    asUid,
    asEmail: flag('--as-email') ?? 'golden@locapush.com',
    ...(projectId === undefined ? {} : { projectId }),
  });
  console.log(
    `loaded projects/${result.projectId}: ${String(result.keys)} keys, ${String(result.releases)} releases`,
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    () => process.exit(0),
    (error: unknown) => {
      console.error(`loadProjectExport: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
