/**
 * Refuse to run anywhere but against a demo-project emulator suite.
 *
 * The suite writes keys, publishes releases and reads bundles. Pointed at anything real it would do
 * all of that to production, so it checks the three things that make that impossible before a
 * browser starts: a `demo-` project id, and the Firestore and Auth emulator hosts.
 */
export default function globalSetup(): void {
  const project = process.env.GCLOUD_PROJECT ?? '';
  if (!project.startsWith('demo-')) {
    throw new Error(
      `GCLOUD_PROJECT is "${project}". The e2e suite only runs against a demo- project; ` +
        'start it with `pnpm test:e2e`, which runs it inside `firebase emulators:exec`.',
    );
  }
  for (const name of [
    'FIRESTORE_EMULATOR_HOST',
    'FIREBASE_AUTH_EMULATOR_HOST',
    'FIREBASE_STORAGE_EMULATOR_HOST',
  ]) {
    if ((process.env[name] ?? '') === '') {
      throw new Error(`${name} is not set. Run the suite through \`pnpm test:e2e\`.`);
    }
  }
}
