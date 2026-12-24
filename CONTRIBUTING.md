# Contributing

Bug reports and pull requests are welcome.

- **Found a bug?** Open an issue with what you did, what you expected and what happened. For an SDK, add
  the platform and the line that `Locapush.instance.describe()` prints (Flutter).
- **Want to add something bigger?** Open an issue first, so we can agree on it before you write it.
- **Security problem?** See [SECURITY.md](SECURITY.md).

Before you send a pull request:

```bash
pnpm lint && pnpm typecheck && pnpm test
```

Add a test that fails without your change. The commit message says what changes for the person who uses
it.

A change in `packages/locapush_flutter` turns `packages/shared/test/sdk-pin.test.ts` red, because that test
compares the package with its last published tag. That is expected: we tag a new version when we merge.

By sending a pull request you agree that your change is published under the license of the folder it is
in: AGPL-3.0 for the panel and the server, MIT for the SDKs, the example app and the plugin.

Comments in the code sometimes name documents such as DECISIONS, DEPLOY.md, the brief or
docs/mcp-design.md. Those are internal notes and are not part of this repository; the comments are meant
to be clear without them. Ask in an issue if one is not.
