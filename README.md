# Locapush

Change the text in your Flutter or iOS app without a store release.

Your strings live in Locapush. When you publish, installed apps download the new release and show it
the next time they start. Every release has a version, and you can go back to an earlier one.

You can work with it in two ways:

- **From your AI assistant.** The Locapush MCP connector lets Claude, Cursor, Codex, VS Code or another
  MCP client upload your strings, save the translations it writes, and publish them.
- **From the web panel.** A keys table with review states, machine translation, history, team roles and
  releases, for people who want to see and edit every string.

```mermaid
flowchart LR
  A[Your AI assistant] -- MCP --> L[Locapush]
  P[Web panel] --> L
  L -- publishes a versioned release --> B[(Public bucket)]
  B -- next launch --> F[Flutter app]
  B -- next launch --> I[iOS app]
```

## Three ways to use it

### 1. Connect your assistant to the hosted version

Free, nothing to install on a server. The address is:

```
https://mcp.locapush.factiostudio.com/mcp
```

| Client      | How to add it                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| Claude      | Customize › Connectors › Add › Add custom connector, and paste the address                                   |
| Claude Code | `claude mcp add --transport http locapush https://mcp.locapush.factiostudio.com/mcp`, then `/mcp` to sign in |
| Codex       | `codex mcp add locapush --url https://mcp.locapush.factiostudio.com/mcp`, then `codex mcp login locapush`    |
| Cursor      | `{"mcpServers":{"locapush":{"url":"https://mcp.locapush.factiostudio.com/mcp"}}}` in `mcp.json`              |
| VS Code     | `{"servers":{"locapush":{"type":"http","url":"https://mcp.locapush.factiostudio.com/mcp"}}}` in `mcp.json`   |
| Gemini CLI  | `gemini mcp add --transport http locapush https://mcp.locapush.factiostudio.com/mcp`                         |

You sign in with Google. Then ask, for example: _Localize this app with Locapush into Turkish and
German._ [The connector page](https://locapush.factiostudio.com/connector) has more prompts, the
limits and answers to common questions.

Claude Code can also install it as a plugin from this repository, together with a skill that knows the
whole workflow:

```
/plugin install locapush --marketplace canpeksoz/locapush
```

### 2. Add the SDK to your app

Both SDKs read releases, keep a verified copy on the device and work offline. They send nothing about
your users: the only request is the download.

| Platform | Package                                                  | Install                                                                           |
| -------- | -------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Flutter  | [`packages/locapush_flutter`](packages/locapush_flutter) | git dependency, pinned to a tag                                                   |
| iOS 15+  | [`packages/locapush_swift`](packages/locapush_swift)     | Swift package: `https://github.com/canpeksoz/locapush.git`, product `LocapushKit` |

The connector's `create_app` tool returns the exact lines for your app, and the panel's Integrations page
has them for Flutter. A complete Flutter example is in
[`packages/locapush_flutter_example`](packages/locapush_flutter_example).

### 3. Run your own

Everything the hosted version runs is in this repository: the panel, the server, the connector and the
SDKs. It runs on a Firebase project of your own. [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md) goes from
an empty project to a published release.

To look around first, start it on your computer. Nothing leaves your machine:

```bash
corepack enable
pnpm install
pnpm dev             # the Firebase emulators and the panel, http://localhost:5173
pnpm seed:cobalt     # in a second terminal: a sample project with 50 keys and three releases
```

Choose **Continue with Google** and pick the `golden@locapush.com` account that the emulator offers.
You need Node 24, Java 21 and the [Firebase CLI](https://firebase.google.com/docs/cli). If the emulator
prints `Cannot determine backend specification. Timeout`, the computer was too busy for its ten-second
limit: set the environment variable `FUNCTIONS_DISCOVERY_TIMEOUT=60` and start it again.

## What the connector can do

| Tool                | What it does                                                | Changes something |
| ------------------- | ----------------------------------------------------------- | ----------------- |
| `list_apps`         | Lists your apps, their languages and live version           | no                |
| `create_app`        | Creates an app and returns its setup steps                  | yes               |
| `add_languages`     | Adds target languages                                       | yes               |
| `sync_strings`      | Uploads source strings, and translations you already have   | yes               |
| `get_untranslated`  | Lists the strings that still need a translation             | no                |
| `push_translations` | Saves translations as unpublished changes                   | yes               |
| `publish_app`       | Publishes a release that installed apps load at next launch | yes, live         |
| `list_releases`     | Lists the releases                                          | no                |
| `rollback_app`      | Makes an earlier release live again, as a new version       | yes, live         |

Your assistant writes the translations; the connector checks them. A translation that loses a
placeholder or a plural form is refused, with the reason, so the assistant can fix it.

## What is in this repository

```
apps/panel/                        the web panel: React, TypeScript, Vite, Tailwind
functions/                         Cloud Functions: publishing, machine translation, the MCP connector
packages/shared/                   types and rules shared by the panel and the functions
packages/locapush_flutter/         Flutter SDK (MIT)
packages/locapush_flutter_example/ example Flutter app (MIT)
packages/locapush_swift/           Swift SDK for iOS (MIT)
plugin/                            the Claude Code plugin (MIT)
rules-tests/, e2e/                 security-rules tests and browser tests, on the Firebase emulators
docs/                              self-hosting, architecture and machine translation
```

## Work on it

```bash
pnpm lint          # ESLint, Prettier and the repository's own checks
pnpm typecheck
pnpm test          # unit tests, then the security rules and integration tests on the emulators
pnpm test:e2e      # the browser tests; once before: pnpm exec playwright install chromium
pnpm test:sdk      # the Flutter package's tests
swift test         # the Swift package's tests
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how the parts fit together, and
[CONTRIBUTING.md](CONTRIBUTING.md) how to send a change. To report a security problem, see
[SECURITY.md](SECURITY.md).

## License

Copyright (C) 2026 Factio Studio.

The panel, the server and everything else here is under the
[GNU Affero General Public License v3.0](LICENSE). If you run a changed version for other people, you
have to offer them its source.

The SDKs, the example app and the plugin are under the MIT License, so you can put them in any app:
[Flutter](packages/locapush_flutter/LICENSE), [Swift](packages/locapush_swift/LICENSE),
[example](packages/locapush_flutter_example/LICENSE), [plugin](plugin/LICENSE).

Locapush is made by [Factio Studio](https://factiostudio.com).
