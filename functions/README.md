# @locapush/functions

The Cloud Functions of Locapush: publishing and rolling back, machine translation, invitations and companies,
and the MCP connector (`src/mcp/`). [ARCHITECTURE.md](../docs/ARCHITECTURE.md) explains how they fit together.

- `pnpm --filter @locapush/functions build` bundles `src/index.ts` into `lib/` with esbuild. Only this folder is
  uploaded, so `@locapush/shared` has to be inside the bundle.
- `@locapush/shared` is a dependency of the repository root, on purpose. Google runs `npm install` on this
  folder's `package.json`, and npm does not know pnpm's `workspace:` addresses.
- The secrets are optional. A secret is used only when its name is in `SECRETS_WITH_A_VERSION` in
  `packages/shared/src/mt-credentials.ts`: a deploy that names a secret without a value fails.
- Deploying needs Firebase's pay-as-you-go plan. The emulators do not.
