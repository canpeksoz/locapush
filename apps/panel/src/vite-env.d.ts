/// <reference types="vite/client" />

/**
 * The panel's environment contract. Vite's own `ImportMetaEnv` carries an
 * `any` index signature; naming every key we read gives us real types and keeps
 * `import.meta.env` out of the unsafe-any lint rules. Values live in
 * `apps/panel/.env` — never hardcode them.
 */
interface ImportMetaEnv {
  readonly VITE_FIREBASE_PROJECT_ID: string;
  readonly VITE_FIREBASE_APP_ID: string;
  readonly VITE_FIREBASE_API_KEY: string;
  readonly VITE_FIREBASE_AUTH_DOMAIN: string;
  readonly VITE_FIREBASE_STORAGE_BUCKET: string;
  readonly VITE_FIREBASE_MESSAGING_SENDER_ID: string;
  // The allowed sign-in domain is deliberately NOT here: it is a security
  // boundary shared with `firestore.rules`, so it comes from
  // `ALLOWED_EMAIL_DOMAIN` in `@locapush/shared`. See `apps/panel/.env`.
  /** `'1'` points the panel at the local emulator suite. */
  readonly VITE_USE_EMULATORS: string;
  /** Optional emulator port overrides, used by `pnpm test:e2e`; see `emulatorPort` in `lib/firebase.ts`. */
  readonly VITE_EMULATOR_AUTH_PORT?: string;
  readonly VITE_EMULATOR_FIRESTORE_PORT?: string;
  readonly VITE_EMULATOR_STORAGE_PORT?: string;
  readonly VITE_EMULATOR_FUNCTIONS_PORT?: string;
  /** `'true'` turns the redesigned UI on; see `src/flags.ts`. */
  readonly VITE_UI_V2?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
