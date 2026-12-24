# How Locapush works

For people who want to read or change the code. To run your own copy, see
[SELF-HOSTING.md](SELF-HOSTING.md).

## The parts

| Part               | What it does                                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `apps/panel`       | The web panel, a React app. It reads and writes Firestore directly and shows changes as they happen.                   |
| `firestore.rules`  | What each signed-in person may read and write.                                                                         |
| `functions`        | What a browser may not do: publish, roll back, translate by machine, invite people. The MCP connector is one of these. |
| `packages/shared`  | Types and rules the panel and the functions must agree on, such as the states of a translation.                        |
| The bundles bucket | Published releases as public files. The SDKs read them without a login.                                                |

A release is a folder with one file per language. `manifest.json`, beside the folders, names the current
version and the hash of every file. Those two kinds of file are all that an app reads, so a client for
another platform is a small piece of work.

## Who may do what

People sign in to the panel with Google. An address is let in when Google has verified it and its domain is
either the operator's own (`OPERATOR_EMAIL_DOMAIN`) or listed in the Firestore document `config/auth`. That
alone shows nothing: access to a project comes only from a membership in its workspace, with one of five
roles. Developers edit strings and settings and publish. Owners and admins also archive projects, manage
members and store engine keys. Translators edit only their own languages, viewers nothing. Nobody can delete
a project: installed apps read it by its id, so that id must never become free.

The table of roles is written three times, because three places enforce it: `firestore.rules` for the
browser, `functions/src/workspaces/authorize.ts` for the functions, which rules do not stop, and
`packages/shared/src/workspaces.ts` for what the panel shows. Change all three together; the tests check
each of them.

The connector is open to every Google account. Each person gets a workspace of their own, whose id starts
with `mcp-`, and its tools reach only projects that the person may edit. Outside the connector such a
workspace is read-only, for its owner too (`panelRole`), so the limits in `functions/src/mcp/config.ts` cannot
be passed through the panel.

## Decisions that explain the code

- **A key's document id is its name.** Two keys with one name cannot exist. There is no rename: a new name
  is a new key, without the history of the old one.
- **A query has one `where`.** The panel loads all keys of a project and filters and sorts in memory. A
  second condition or an `orderBy` would need a composite index, and the emulator does not ask for one: a
  missing index works on your computer and fails in production.
- **`memberUids` repeats the member list.** Firestore checks a list query without looking at a document, so
  "which workspaces am I in" cannot be answered from the `members` subcollection. The array answers that
  query and nothing else; the role is in `members`.
- **Every change of a translation's status goes through `packages/shared/src/status.ts`.** It is pure and
  has no clock, so all of it is tested without a database.
- **A string without a translation is left out of the release.** The app then shows the source language
  instead of a blank. A language with no translated string gets no file at all.
- **A published version never changes and is never deleted.** An app may still be reading it. A rollback
  copies the old files into a new version, because apps only accept a newer one.
- **The manifest is written last.** Publishing writes every language file first, so a run that stops
  halfway leaves apps on the previous release.
- **Machine translation runs from a queue.** A person's action adds entries to `mtQueue`, and a scheduled
  function translates them in groups, one group per language. No database trigger calls a translation
  service, so an edit can never start a chain of paid requests.
