/**
 * Refuse to start `pnpm test:e2e:prod` from a shell pointed at emulators.
 *
 * The production target never reads these variables, but a shell that has them set was meant for
 * `pnpm test:e2e`; running the production walk from it is a mistake worth a sentence rather than a
 * confusing failure. The saved session is checked by the spec itself.
 */
export default function globalSetup(): void {
  for (const name of [
    'FIRESTORE_EMULATOR_HOST',
    'FIREBASE_AUTH_EMULATOR_HOST',
    'FIREBASE_STORAGE_EMULATOR_HOST',
    'FIREBASE_EMULATOR_HUB',
  ]) {
    if ((process.env[name] ?? '') !== '') {
      throw new Error(`${name} is set. The production read-only run never talks to an emulator.`);
    }
  }
}
