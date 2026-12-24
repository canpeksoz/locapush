/**
 * Every value that names a deployment: the Firebase project, the bucket bundles are served from,
 * the region, the hosting origin, the operator's own sign-in domain and workspace.
 *
 * WHY ONE MODULE. Before the Locapush rename these were literals scattered over the panel, the
 * Functions, the scripts and the rules, each naming one specific (now deleted) production project.
 * They live here now, as neutral defaults, so that standing the product up in a new Firebase project
 * is one command — `pnpm setup:project <projectId>` (see `docs/SELF-HOSTING.md`) — which
 * rewrites the placeholder values in THIS file (plus `.firebaserc`, `firebase.json`, `apps/panel/.env`
 * and `functions/.env.<projectId>`). Only `PUBLIC_SITE` is left to fill in by hand.
 *
 * Values that are `__LIKE_THIS__` are placeholders: nothing can be deployed or reached with them.
 *
 * Values that the rules files must repeat (rules cannot import TypeScript) are held equal to these
 * by tests that read the rules off disk: `test/allowed-domain.test.ts` for the sign-in domain,
 * `test/bundles-bucket.test.ts` for the bucket.
 *
 * The package stays dependency-free (see `index.ts`): no `process.env`, no `import.meta.env` here.
 * A value that varies per deployment is written into this file by `setup:project`, not read at boot,
 * for the reason `auth-domain.ts` gives: a runtime override is a copy the rules do not enforce.
 */

/** The production Firebase project id. A placeholder until `pnpm setup:project <projectId>`. */
export const PRODUCTION_PROJECT_ID = '__FIREBASE_PROJECT_ID__';

/**
 * The emulator-only project every local suite and `pnpm dev` run under. A `demo-` id makes the
 * emulators refuse to reach any real Google service.
 */
export const DEMO_PROJECT_ID = 'demo-locapush';

/** The region every Cloud Function is deployed to (`functions/src/region.ts` repeats it). */
export const FUNCTIONS_REGION_DEFAULT = 'europe-west1';

/** The Hosting site the panel deploys to. `firebase.json`'s `hosting.site` repeats it. */
export const PRODUCTION_HOSTING_SITE = '__FIREBASE_PROJECT_ID__';

/** The production panel origin (the `PRODUCTION_HOSTING_SITE` site, not the project's default). */
export const PRODUCTION_HOSTING_ORIGIN = `https://${PRODUCTION_HOSTING_SITE}.web.app`;

/**
 * The public pages the MCP connector points people to. They say who runs this deployment and under
 * which terms, so a self-hosted copy must name its own.
 */
export const PUBLIC_SITE = {
  website: 'https://example.com',
  connectorDocs: 'https://github.com/canpeksoz/locapush#readme',
  privacy: 'https://example.com/privacy',
  terms: 'https://example.com/terms',
  supportEmail: 'support@example.com',
} as const;

/**
 * The public bucket published bundles are written to and served from. NOT the Firebase default
 * bucket — see `bundle.ts`. `functions/.env.<projectId>` must set the same value (asserted).
 */
export const PRODUCTION_BUNDLES_BUCKET = `${PRODUCTION_PROJECT_ID}-bundles`;

/**
 * The operator's own Google Workspace domain: the one domain that may always sign in, and the
 * built-in company in Settings › Companies. `firestore.rules` repeats it (asserted).
 * Neutral default until the operator sets theirs (`setup:project --allowed-domain`).
 */
export const OPERATOR_EMAIL_DOMAIN = 'locapush.com';

/** The id of the workspace the bootstrap creates for the operator. */
export const OPERATOR_WORKSPACE_ID = 'operator';

/** The operator's display name: that workspace's name, and the built-in company's name. */
export const OPERATOR_NAME = 'Operator';

/**
 * Workspaces that never pay and have no usage limits. The operator's ruling (2026-11-18): the
 * operator's own workspace is the first; every other company's terms are decided one by one.
 * Add an id here to exempt another workspace.
 */
export const UNLIMITED_WORKSPACES: readonly string[] = [OPERATOR_WORKSPACE_ID];

/** The public repository both SDKs are installed from. */
export const SDK_REPOSITORY = {
  https: 'https://github.com/canpeksoz/locapush.git',
  ssh: 'git@github.com:canpeksoz/locapush.git',
} as const;
