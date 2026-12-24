/**
 * The nine connector tools and the `localize_app` prompt (`docs/mcp-design.md` section 8).
 *
 * Every tool acts as the signed-in person. Nothing here calls an AI model: the person's own AI
 * agent translates, and these tools only read and write Locapush.
 */
import { FieldPath, FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  DEFAULT_AUTO_RETRANSLATE_OUTDATED,
  DEFAULT_MT_MODEL,
  NEVER_PUBLISHED_VERSION,
  applyImport,
  createKeyState,
  editSource,
  extractPlaceholders,
  fillMachine,
  hasUneditableIcuSyntax,
  inferKeyType,
  isMcpSpace,
  isRtlLocale,
  isValidKeyName,
  namespaceOf,
  normalizeIcuQuoting,
  rendersAsIcu,
  resolveLocale,
  SDK_GIT_REF,
  SDK_GIT_URL,
  SDK_PACKAGE_PATH,
  type KeyDoc,
  type KeyHistoryDoc,
  type KeyType,
  type Placeholder,
  type ProjectDoc,
  type ReleaseDoc,
} from '@locapush/shared';
import { validateTranslation } from '../mt/request';
import { isPublishError } from '../publish/errors';
import { isPublishBusy, withPublishLease } from '../publish/lease';
import { publishProject, type PublishDeps } from '../publish/publish';
import { rollbackProject } from '../publish/rollback';
import { setProjectLocales } from '../projects/set-locales';
import { assertMcpCapability, isPanelEmail } from '../workspaces/authorize';
import {
  CHARS_PER_STRING,
  KEYS_PER_TRANSACTION,
  PERSON_LIMITS,
  SPACE_LIMITS,
  STRINGS_PER_CALL,
  UNTRANSLATED_PAGE_MAX,
  UNTRANSLATED_REPLY_CHARS,
  WRITES_PER_TRANSACTION,
  hasPrintfSpecifier,
  startOfUtcDay,
} from './config';
import type { McpPerson } from './provider';
import { ownSpaceId } from './space';

export interface ToolDeps {
  db: Firestore;
  /** Built per publish, so an unset bucket fails that publish and nothing else. */
  publishDeps: () => PublishDeps;
  /** `https://storage.googleapis.com/{bucket}` for the SDK setup steps. */
  bundleBaseUrl: () => string;
  now: () => Date;
}

type Skip = { key: string; locale?: string; reason: string };

class ToolRefusal extends Error {}

function refuse(message: string): never {
  throw new ToolRefusal(message);
}

function result(value: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  };
}

/** A refusal is an answer the agent can act on, not a protocol error. */
async function answer(run: () => Promise<unknown>) {
  try {
    return result(await run());
  } catch (error) {
    if (error instanceof ToolRefusal || isPublishError(error)) {
      return { content: [{ type: 'text' as const, text: error.message }], isError: true };
    }
    // Rethrown, the SDK would send the raw message to the client and log nothing.
    console.error('mcp tool failed', error);
    return {
      content: [
        {
          type: 'text' as const,
          text: 'Locapush could not finish this. Try again in a few minutes. What was already saved stays saved.',
        },
      ],
      isError: true,
    };
  }
}

/** Own entries only: a string key named `constructor` must not read `Object.prototype`. */
function entryOf(map: Record<string, string> | undefined, key: string): string | undefined {
  return map !== undefined && Object.hasOwn(map, key) ? map[key] : undefined;
}

function placeholdersOf(text: string): Placeholder[] {
  return extractPlaceholders(text).map((name) => ({ name, type: 'string' }));
}

function countStrings(translations: Record<string, Record<string, string>> | undefined): number {
  return Object.values(translations ?? {}).reduce((sum, m) => sum + Object.keys(m).length, 0);
}

/**
 * Groups that fit one Firestore transaction: at most KEYS_PER_TRANSACTION keys and at most
 * WRITES_PER_TRANSACTION writes, the project document included.
 */
export function transactionGroups<T>(items: readonly T[], writesOf: (item: T) => number): T[][] {
  const out: T[][] = [];
  let group: T[] = [];
  let writes = 1;
  for (const item of items) {
    const cost = writesOf(item);
    if (
      group.length > 0 &&
      (group.length === KEYS_PER_TRANSACTION || writes + cost > WRITES_PER_TRANSACTION)
    ) {
      out.push(group);
      group = [];
      writes = 1;
    }
    group.push(item);
    writes += cost;
  }
  if (group.length > 0) out.push(group);
  return out;
}

function historyEntry(entry: Omit<KeyHistoryDoc, 'at' | 'via'>) {
  return { ...entry, via: 'mcp' as const, at: FieldValue.serverTimestamp() };
}

/** Checks every stored text gets, source or translation. `undefined` = it passes. */
function textRejectionOf(text: string): string | undefined {
  if (text.trim() === '') return 'empty';
  if (text.length > CHARS_PER_STRING) return 'too-long';
  if (hasPrintfSpecifier(text)) return 'printf-placeholder';
  // A plural or select must be the whole string: the Flutter SDK renders one only when it opens the
  // string (inside other text the device shows raw ICU), and only a whole-string plural is typed
  // `plural` and gets its categories checked, on every platform.
  if (hasUneditableIcuSyntax(text) && !rendersAsIcu(text)) return 'icu-inside-text';
  return undefined;
}

/** Is the text a valid translation of `source` for `locale`? `undefined` = yes. */
function rejectionOf(
  type: KeyType,
  locale: string,
  source: string,
  text: string,
): string | undefined {
  const textReason = textRejectionOf(text);
  if (textReason !== undefined) return textReason;
  return validateTranslation({
    keyType: type,
    targetLocale: locale,
    sourceText: source,
    translation: text,
  });
}

/** The stored code for a language, by the registry the panel's `requireLocales` uses. */
function localeCode(code: string): string {
  const info = resolveLocale(code);
  if (info === undefined) {
    refuse(`"${code}" is not a language code Locapush accepts (examples: en, tr, pt-BR, zh-Hant).`);
  }
  return info.code;
}

function setupSteps(
  platform: 'flutter' | 'ios',
  appId: string,
  sourceLocale: string,
  baseUrl: string,
): string {
  if (platform === 'flutter') {
    return [
      'Flutter setup (package locapush_flutter):',
      `1. Add to pubspec.yaml dependencies: locapush_flutter: {git: {url: ${SDK_GIT_URL}, path: ${SDK_PACKAGE_PATH}, ref: ${SDK_GIT_REF}}}`,
      `2. After the first publish_app, ship a copy in the app: dart run locapush_flutter:fetch_bundled_assets --project-id ${appId} --base-url ${baseUrl} --out assets/locapush, and list assets/locapush/ and assets/locapush/<version>/ under flutter: assets:.`,
      `3. In main(): await Locapush.init(projectId: '${appId}', bundleBaseUrl: '${baseUrl}', bundledAssetsPath: 'assets/locapush', fallbackLocale: '${sourceLocale}');`,
      "4. Replace every user-facing string with Locapush.instance.tr('key') or tr('key', args: {'name': value}).",
      '5. Optional: dart run locapush_flutter:gen_keys --in assets/locapush/<version>/<source>.json --out lib/l10n/locapush_keys.dart for typed key names.',
    ].join('\n');
  }
  return [
    'iOS setup (Swift package LocapushKit, iOS 15+):',
    `1. Add the Swift package ${SDK_GIT_URL} and its product LocapushKit to the app target.`,
    `2. After the first publish_app, ship a copy in the app: git clone --depth 1 ${SDK_GIT_URL}, then swift run --package-path locapush locapush-fetch ${appId} <app>/Locapush ${baseUrl}, and add <app>/Locapush to the target as a folder reference named Locapush.`,
    `3. At launch: Locapush.start(projectId: "${appId}", bundleBaseURL: URL(string: "${baseUrl}")!, fallbackLocale: "${sourceLocale}")`,
    '4. Replace NSLocalizedString / String(localized:) / Text("...") with Locapush.shared!.string("key"), string("key", ["name": value]) or plural("key", count: n).',
  ].join('\n');
}

/** Facts about the format, never instructions: a tool description must not tell the agent what to do. */
const STRING_FORMAT = [
  'String format:',
  '- A key name is lowercase letters and digits, with single "." or "_" between them: home.title, settings_logout_button.',
  '- A placeholder is {name}. Strings with printf forms (%@, %d, %1$s) are rejected.',
  '- A plural or select is ICU and is the whole string, with the other words inside each option: {count, plural, one {You have # item} other {You have # items}}. A translation has every plural category its language uses, and keeps the # of the source.',
  "- An apostrophe next to a brace is doubled ('').",
].join('\n');

/** Every hint is explicit: Claude's directory asks for the first two, ChatGPT's for all of them. */
const READS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
/** Adds something new and changes nothing that is there. */
const ADDS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
/** Replaces saved text. */
const EDITS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};
/** Changes what every installed app shows, through files anyone can read. */
const RELEASES = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

const APP_ID = z.string().describe('App id from list_apps or create_app');

export function registerTools(server: McpServer, deps: ToolDeps, person: McpPerson): void {
  const { db } = deps;

  async function app(appId: string) {
    const access = await assertMcpCapability(db, appId, person.uid, person.email);
    const data = access.project.data() as ProjectDoc;
    // Archiving is how an app is taken down (section 11); the connector must not bring it back.
    if (data.archived === true) refuse('This app is archived and cannot be changed.');
    return { ...access, data };
  }

  /**
   * Counts one call and its strings against the person's UTC day. Counted here and not per HTTP
   * request, because one request can carry a batch of calls.
   */
  async function spend(strings: number) {
    if (strings > STRINGS_PER_CALL)
      refuse(`limit: at most ${STRINGS_PER_CALL} strings per call; split them.`);
    const ref = db.doc(`mcpUsage/${person.uid}`);
    const day = deps.now().toISOString().slice(0, 10);
    await db.runTransaction(async (tx) => {
      const used = (await tx.get(ref)).data() as
        { day: string; calls: number; strings: number } | undefined;
      const today = used?.day === day ? used : { calls: 0, strings: 0 };
      const next = { day, calls: today.calls + 1, strings: today.strings + strings };
      if (next.calls > PERSON_LIMITS.callsPerDay || next.strings > PERSON_LIMITS.stringsPerDay) {
        refuse(
          `limit: at most ${PERSON_LIMITS.callsPerDay} calls and ${PERSON_LIMITS.stringsPerDay} strings per person per day; the count starts again at 00:00 UTC. What was already saved stays saved.`,
        );
      }
      tx.set(ref, next);
    });
  }

  /** Every tool runs through this: a call that is not counted has no limit. */
  function counted(strings: number, run: () => Promise<unknown>) {
    return answer(async () => {
      await spend(strings);
      return run();
    });
  }

  /**
   * The app's releases since the start of the UTC day; a rollback carries `rolledBackTo`.
   *
   * shortcut: read before the publish takes its lease, so calls at once can pass the daily limit by
   * one or two; count under the lease when a release costs someone money.
   */
  async function releasesToday(appId: string) {
    const today = await db
      .collection(`projects/${appId}/releases`)
      .where('publishedAt', '>=', Timestamp.fromDate(startOfUtcDay(deps.now())))
      .get();
    return today.docs;
  }

  server.registerTool(
    'list_apps',
    {
      title: 'List apps',
      description:
        "Lists the Locapush apps this account can change, with each app's id, platform, source and target languages, string count, live version and whether it has unpublished changes.",
      inputSchema: {},
      annotations: READS,
    },
    () =>
      counted(0, async () => {
        const spaces = await db
          .collection('workspaces')
          .where('memberUids', 'array-contains', person.uid)
          .get();
        const panelOk = await isPanelEmail(db, person.email);
        const apps: unknown[] = [];
        for (const ws of spaces.docs) {
          if (!isMcpSpace(ws.id) && !panelOk) continue;
          const role: unknown = (await ws.ref.collection('members').doc(person.uid).get()).get(
            'role',
          );
          if (role !== 'owner' && role !== 'admin' && role !== 'developer') continue;
          const projects = await db.collection('projects').where('workspaceId', '==', ws.id).get();
          for (const p of projects.docs) {
            const d = p.data() as ProjectDoc;
            if (d.archived === true) continue;
            apps.push({
              appId: p.id,
              name: d.name,
              platform: d.platform,
              sourceLocale: d.sourceLocale,
              locales: d.locales,
              keyCount: d.keyCount,
              liveVersion: d.publishedVersion,
              hasUnpublishedChanges: d.draftDirty,
              workspace: isMcpSpace(ws.id) ? 'yours' : (ws.get('name') as string),
            });
          }
        }
        return { apps };
      }),
  );

  server.registerTool(
    'create_app',
    {
      title: 'Create app',
      description: `Creates a Locapush app (at most ${SPACE_LIMITS.apps} per account) and returns its id and the steps that make a Flutter or iOS app load its published strings.`,
      inputSchema: {
        name: z.string().min(1).max(80),
        platform: z.enum(['flutter', 'ios']),
        sourceLocale: z.string().describe('Language the app is written in, e.g. en'),
        locales: z.array(z.string()).describe('Target languages, e.g. ["tr", "pt-BR", "zh-Hant"]'),
      },
      annotations: ADDS,
    },
    (input) =>
      counted(0, async () => {
        const sourceLocale = localeCode(input.sourceLocale);
        const locales = [...new Set(input.locales.map(localeCode))].filter(
          (l) => l !== sourceLocale,
        );
        if (locales.length > SPACE_LIMITS.languagesPerApp)
          refuse(`limit: at most ${SPACE_LIMITS.languagesPerApp} languages per app.`);
        const wsId = ownSpaceId(person.uid);
        const memberRef = db.doc(`workspaces/${wsId}/members/${person.uid}`);
        const ref = db.collection('projects').doc();
        await db.runTransaction(async (tx) => {
          const member = await tx.get(memberRef);
          if (!member.exists)
            refuse('Your Locapush space is missing. Disconnect and connect Locapush again.');
          const existing = await tx.get(db.collection('projects').where('workspaceId', '==', wsId));
          if (existing.docs.filter((d) => d.get('archived') !== true).length >= SPACE_LIMITS.apps) {
            refuse(`limit: at most ${SPACE_LIMITS.apps} apps per person.`);
          }
          // Every create_app writes this document, so two at once run one after the other and the
          // second counts the first one's app.
          tx.update(memberRef, { lastActiveAt: FieldValue.serverTimestamp() });
          tx.create(ref, {
            name: input.name,
            platform: input.platform,
            sourceLocale,
            locales,
            rtlLocales: locales.filter((l) => isRtlLocale(l)),
            memberUids: [person.uid],
            keyCount: 0,
            publishedVersion: NEVER_PUBLISHED_VERSION,
            draftDirty: false,
            autoRetranslateOutdated: DEFAULT_AUTO_RETRANSLATE_OUTDATED,
            mtModel: DEFAULT_MT_MODEL,
            workspaceId: wsId,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });
        });
        return {
          appId: ref.id,
          // The stored spellings, which every other tool matches exactly.
          sourceLocale,
          locales,
          setup: setupSteps(input.platform, ref.id, sourceLocale, deps.bundleBaseUrl()),
          next: 'Upload the strings with sync_strings.',
        };
      }),
  );

  server.registerTool(
    'add_languages',
    {
      title: 'Add languages',
      description: `Adds target languages to an app (at most ${SPACE_LIMITS.languagesPerApp}). Existing strings are untranslated in a new language.`,
      inputSchema: {
        appId: APP_ID,
        locales: z.array(z.string()).min(1).describe('Languages to add, e.g. ["de", "ja"]'),
      },
      annotations: { ...ADDS, idempotentHint: true },
    },
    (input) =>
      counted(0, async () => {
        const { workspaceId } = await app(input.appId);
        const added = input.locales.map(localeCode);
        // `setProjectLocales` removes every language its list leaves out, so the list is read and
        // written under one lease: two calls at once would each remove the other's language.
        return leased(
          withPublishLease(db, input.appId, async () => {
            const data = (await db.doc(`projects/${input.appId}`).get()).data() as ProjectDoc;
            const wanted = [...new Set([...data.locales, ...added])].filter(
              (l) => l !== data.sourceLocale,
            );
            if (isMcpSpace(workspaceId) && wanted.length > SPACE_LIMITS.languagesPerApp) {
              refuse(`limit: at most ${SPACE_LIMITS.languagesPerApp} languages per app.`);
            }
            if (wanted.length !== data.locales.length) {
              await setProjectLocales({ db }, { projectId: input.appId, locales: wanted });
            }
            return { locales: wanted };
          }),
        );
      }),
  );

  server.registerTool(
    'sync_strings',
    {
      title: 'Upload strings',
      description: `Uploads source strings: creates new keys and updates changed ones, whose translations become outdated. Can also import translations the app already has for the same keys. Deletes nothing and publishes nothing. At most ${STRINGS_PER_CALL} strings per call, counted across languages, ${CHARS_PER_STRING} characters each and ${SPACE_LIMITS.keysPerApp} keys per app. Rejected entries come back with a reason.\n${STRING_FORMAT}`,
      inputSchema: {
        appId: APP_ID,
        strings: z.record(z.string(), z.string()).describe('{ key: source text }'),
        descriptions: z
          .record(z.string(), z.string())
          .optional()
          .describe('{ key: context for translators }'),
        translations: z
          .record(z.string(), z.record(z.string(), z.string()))
          .optional()
          .describe('{ locale: { key: text } }'),
      },
      annotations: EDITS,
    },
    (input) =>
      counted(Object.keys(input.strings).length + countStrings(input.translations), async () => {
        const { data, workspaceId } = await app(input.appId);
        const skipped: Skip[] = [];
        const accepted = Object.entries(input.strings).filter(([key, text]) => {
          let reason = isValidKeyName(key) ? textRejectionOf(text) : 'invalid-key-name';
          if ((entryOf(input.descriptions, key)?.length ?? 0) > CHARS_PER_STRING)
            reason ??= 'description-too-long';
          if (reason !== undefined) skipped.push({ key, reason });
          return reason === undefined;
        });
        const acceptedKeys = new Set(accepted.map(([key]) => key));
        for (const [locale, byKey] of Object.entries(input.translations ?? {})) {
          const known = data.locales.includes(locale);
          for (const key of Object.keys(byKey)) {
            if (!known) {
              skipped.push({
                key,
                locale,
                reason: locale === data.sourceLocale ? 'source-locale' : 'unknown-locale',
              });
            } else if (!acceptedKeys.has(key)) {
              skipped.push({ key, locale, reason: 'no-source-string' });
            }
          }
        }
        const counts = { created: 0, changed: 0, unchanged: 0, translationsWritten: 0 };
        const projectRef = db.doc(`projects/${input.appId}`);
        if (isMcpSpace(workspaceId) && accepted.length > 0) {
          // All or nothing: refuse before the first group commits (section 9).
          const snaps = await db.getAll(
            ...accepted.map(([key]) => projectRef.collection('keys').doc(key)),
          );
          const adding = snaps.filter((snap) => !snap.exists).length;
          if (data.keyCount + adding > SPACE_LIMITS.keysPerApp) {
            refuse(
              `limit: at most ${SPACE_LIMITS.keysPerApp} strings per app; this upload adds ${adding} to ${data.keyCount}.`,
            );
          }
        }
        const cellsOf = (key: string) =>
          Object.values(input.translations ?? {}).filter(
            (byKey) => entryOf(byKey, key) !== undefined,
          ).length;
        // A key costs its own write, one created or edited history entry, and one per translation.
        for (const group of transactionGroups(accepted, ([key]) => 2 + cellsOf(key))) {
          const outcome = await db.runTransaction(async (tx) => {
            const project = (await tx.get(projectRef)).data() as ProjectDoc;
            const refs = group.map(([key]) => projectRef.collection('keys').doc(key));
            const snaps = await tx.getAll(...refs);
            const local = { created: 0, changed: 0, unchanged: 0, translationsWritten: 0 };
            const localSkips: Skip[] = [];
            const newCount = snaps.filter((s) => !s.exists).length;
            if (isMcpSpace(workspaceId) && project.keyCount + newCount > SPACE_LIMITS.keysPerApp) {
              refuse(`limit: at most ${SPACE_LIMITS.keysPerApp} strings per app.`);
            }
            let touched = false;
            let dirtied = false;
            group.forEach(([key, sourceText], i) => {
              const snap = snaps[i]!;
              const ref = refs[i]!;
              const existing = snap.data() as KeyDoc | undefined;
              let state =
                existing === undefined
                  ? createKeyState({
                      sourceLocale: project.sourceLocale,
                      locales: project.locales,
                      sourceText,
                    })
                  : { translations: { ...existing.translations }, status: { ...existing.status } };
              let type = existing?.type ?? inferKeyType(sourceText);
              const sourceChanged =
                existing !== undefined &&
                existing.translations[project.sourceLocale] !== sourceText;
              if (sourceChanged) {
                state = editSource(state, {
                  sourceLocale: project.sourceLocale,
                  text: sourceText,
                }).state;
                type = inferKeyType(sourceText);
                tx.set(
                  ref.collection('history').doc(),
                  historyEntry({
                    kind: 'edited',
                    locale: project.sourceLocale,
                    before: existing.translations[project.sourceLocale] ?? '',
                    after: sourceText,
                    status: 'source',
                    by: person.uid,
                  }),
                );
              }
              let wroteTranslation = false;
              for (const [locale, byKey] of Object.entries(input.translations ?? {})) {
                const text = entryOf(byKey, key);
                if (text === undefined || !project.locales.includes(locale)) continue;
                const normalized = normalizeIcuQuoting(text);
                const reason = rejectionOf(type, locale, sourceText, normalized);
                if (reason !== undefined) {
                  localSkips.push({ key, locale, reason });
                  continue;
                }
                const before = state.translations[locale] ?? '';
                const applied = applyImport(state, {
                  locale,
                  text: normalized,
                  importedStatus: 'machine',
                  conflictRule: 'keep_reviewed',
                  sourceLocale: project.sourceLocale,
                });
                if (!applied.written) {
                  if (applied.skipReason !== undefined)
                    localSkips.push({ key, locale, reason: applied.skipReason });
                  continue;
                }
                state = applied.state;
                wroteTranslation = true;
                local.translationsWritten += 1;
                tx.set(
                  ref.collection('history').doc(),
                  historyEntry({
                    kind: 'imported',
                    locale,
                    before,
                    after: normalized,
                    status: state.status[locale] ?? 'machine',
                    by: person.uid,
                  }),
                );
              }
              const description = entryOf(input.descriptions, key);
              if (existing === undefined) {
                local.created += 1;
                touched = true;
                dirtied = true;
                tx.create(ref, {
                  name: key,
                  namespace: namespaceOf(key),
                  description: description ?? '',
                  tags: [],
                  type,
                  placeholders: placeholdersOf(sourceText),
                  translations: state.translations,
                  status: state.status,
                  dirty: true,
                  updatedBy: person.uid,
                  sourceUpdatedAt: FieldValue.serverTimestamp(),
                  updatedAt: FieldValue.serverTimestamp(),
                });
                tx.set(
                  ref.collection('history').doc(),
                  historyEntry({
                    kind: 'created',
                    before: '',
                    after: sourceText,
                    status: 'source',
                    by: person.uid,
                  }),
                );
              } else if (
                sourceChanged ||
                wroteTranslation ||
                (description !== undefined && description !== existing.description)
              ) {
                if (sourceChanged) local.changed += 1;
                else local.unchanged += 1;
                touched = true;
                // A description is not shipped, so it alone leaves nothing to publish.
                const shipped = sourceChanged || wroteTranslation;
                if (shipped) dirtied = true;
                const declared = new Set(existing.placeholders.map((p) => p.name));
                tx.update(ref, {
                  translations: state.translations,
                  status: state.status,
                  type,
                  placeholders: [
                    ...existing.placeholders,
                    ...placeholdersOf(sourceText).filter((p) => !declared.has(p.name)),
                  ],
                  ...(description === undefined ? {} : { description }),
                  ...(sourceChanged ? { sourceUpdatedAt: FieldValue.serverTimestamp() } : {}),
                  ...(shipped ? { dirty: true } : {}),
                  updatedBy: person.uid,
                  updatedAt: FieldValue.serverTimestamp(),
                });
              } else {
                local.unchanged += 1;
              }
            });
            if (touched) {
              tx.update(projectRef, {
                keyCount: FieldValue.increment(newCount),
                ...(dirtied ? { draftDirty: true } : {}),
                updatedAt: FieldValue.serverTimestamp(),
              });
            }
            return { local, localSkips };
          });
          counts.created += outcome.local.created;
          counts.changed += outcome.local.changed;
          counts.unchanged += outcome.local.unchanged;
          counts.translationsWritten += outcome.local.translationsWritten;
          skipped.push(...outcome.localSkips);
        }
        return { ...counts, skipped };
      }),
  );

  server.registerTool(
    'get_untranslated',
    {
      title: 'Get untranslated strings',
      description:
        "Returns one language's strings that have no translation or an outdated one, with the source text and, where there is one, the outdated translation, the context for translators, the placeholders and the type. nextCursor is present when more remain.",
      inputSchema: {
        appId: APP_ID,
        locale: z.string().describe('One target language of the app, e.g. tr'),
        limit: z.number().int().min(1).max(UNTRANSLATED_PAGE_MAX).optional(),
        cursor: z.string().optional().describe('nextCursor of the previous page'),
      },
      annotations: READS,
    },
    (input) =>
      counted(0, async () => {
        const { data } = await app(input.appId);
        const locale = localeCode(input.locale);
        if (!data.locales.includes(locale))
          refuse(`${locale} is not a language of this app. add_languages adds it.`);
        if (input.cursor === '' || input.cursor?.includes('/'))
          refuse('This cursor did not come from get_untranslated. Start again without one.');
        const limit = input.limit ?? 200;
        let query = db
          .collection(`projects/${input.appId}/keys`)
          .where(new FieldPath('status', locale), 'in', ['empty', 'outdated'])
          .orderBy(FieldPath.documentId())
          .limit(limit);
        if (input.cursor !== undefined) query = query.startAfter(input.cursor);
        const page = await query.get();
        const strings: unknown[] = [];
        let chars = 0;
        let last: string | undefined;
        let more = page.docs.length === limit;
        for (const doc of page.docs) {
          const key = doc.data() as KeyDoc;
          if (key.deprecated !== true) {
            const current = key.translations[locale] ?? '';
            const row = {
              key: doc.id,
              source: key.translations[data.sourceLocale] ?? '',
              ...(current === '' ? {} : { current }),
              ...(key.description === '' ? {} : { description: key.description }),
              ...(key.placeholders.length === 0
                ? {}
                : { placeholders: key.placeholders.map((p) => p.name) }),
              ...(key.type === 'text' ? {} : { type: key.type }),
            };
            chars += JSON.stringify(row).length;
            // The first row always goes out, so every page moves the cursor.
            if (strings.length > 0 && chars > UNTRANSLATED_REPLY_CHARS) {
              more = true;
              break;
            }
            strings.push(row);
          }
          last = doc.id;
        }
        return { locale, strings, ...(more && last !== undefined ? { nextCursor: last } : {}) };
      }),
  );

  server.registerTool(
    'push_translations',
    {
      title: 'Save translations',
      description: `Saves translations for existing keys, replacing earlier ones, without publishing them. Translations a person approved are kept. At most ${STRINGS_PER_CALL} strings per call, counted across languages, ${CHARS_PER_STRING} characters each. Rejected entries come back with a reason.\n${STRING_FORMAT}`,
      inputSchema: {
        appId: APP_ID,
        translations: z
          .record(z.string(), z.record(z.string(), z.string()))
          .describe('{ locale: { key: text } }'),
      },
      annotations: EDITS,
    },
    (input) =>
      counted(countStrings(input.translations), async () => {
        const { data } = await app(input.appId);
        const skipped: Skip[] = [];
        const byKey = new Map<string, Array<[string, string]>>();
        for (const [locale, entries] of Object.entries(input.translations)) {
          for (const [key, text] of Object.entries(entries)) {
            if (locale === data.sourceLocale)
              skipped.push({ key, locale, reason: 'source-locale' });
            else if (!data.locales.includes(locale))
              skipped.push({ key, locale, reason: 'unknown-locale' });
            else if (!isValidKeyName(key)) skipped.push({ key, locale, reason: 'unknown-key' });
            else byKey.set(key, [...(byKey.get(key) ?? []), [locale, text]]);
          }
        }
        let written = 0;
        const projectRef = db.doc(`projects/${input.appId}`);
        // A key costs its own write and one history entry per translation.
        for (const group of transactionGroups(
          [...byKey.entries()],
          ([, cells]) => 1 + cells.length,
        )) {
          const outcome = await db.runTransaction(async (tx) => {
            const refs = group.map(([key]) => projectRef.collection('keys').doc(key));
            const snaps = await tx.getAll(...refs);
            const localSkips: Skip[] = [];
            let localWritten = 0;
            group.forEach(([key, cells], i) => {
              const existing = snaps[i]!.data() as KeyDoc | undefined;
              if (existing === undefined) {
                for (const [locale] of cells)
                  localSkips.push({ key, locale, reason: 'unknown-key' });
                return;
              }
              const source = existing.translations[data.sourceLocale] ?? '';
              let state = {
                translations: { ...existing.translations },
                status: { ...existing.status },
              };
              let changed = false;
              for (const [locale, raw] of cells) {
                const text = normalizeIcuQuoting(raw);
                const reason = rejectionOf(existing.type, locale, source, text);
                if (reason !== undefined) {
                  localSkips.push({ key, locale, reason });
                  continue;
                }
                const current = state.status[locale];
                if (current === 'reviewed') {
                  localSkips.push({ key, locale, reason: 'reviewed' });
                  continue;
                }
                if (state.translations[locale] === text && current === 'machine') continue;
                const before = state.translations[locale] ?? '';
                const next = fillMachine(state, {
                  locale,
                  text,
                  allowOutdated: true,
                  allowMachine: true,
                });
                if (next === state) {
                  localSkips.push({ key, locale, reason: 'not-writable' });
                  continue;
                }
                state = next;
                changed = true;
                localWritten += 1;
                tx.set(
                  refs[i]!.collection('history').doc(),
                  historyEntry({
                    kind: 'machine',
                    locale,
                    before,
                    after: text,
                    status: 'machine',
                    by: person.uid,
                  }),
                );
              }
              if (changed) {
                tx.update(refs[i]!, {
                  translations: state.translations,
                  status: state.status,
                  dirty: true,
                  updatedBy: person.uid,
                  updatedAt: FieldValue.serverTimestamp(),
                });
              }
            });
            if (localWritten > 0)
              tx.update(projectRef, { draftDirty: true, updatedAt: FieldValue.serverTimestamp() });
            return { localSkips, localWritten };
          });
          written += outcome.localWritten;
          skipped.push(...outcome.localSkips);
        }
        return { written, skipped };
      }),
  );

  /** The lease is shared with the panel, so a run that holds it is an answer, not a failure. */
  async function leased<T>(run: Promise<T>): Promise<T> {
    try {
      return await run;
    } catch (error) {
      if (isPublishBusy(error))
        refuse(
          'busy: another publish, rollback or language change of this app is running. Try again in a few minutes.',
        );
      throw error;
    }
  }

  server.registerTool(
    'publish_app',
    {
      title: 'Publish app',
      description: `Publishes the app's saved strings as a new release, which installed apps load at their next launch. The release files are readable at a public URL. At most ${SPACE_LIMITS.publishesPerAppPerDay} publishes per app per day.`,
      inputSchema: { appId: APP_ID },
      annotations: RELEASES,
    },
    (input) =>
      counted(0, async () => {
        const { data, workspaceId } = await app(input.appId);
        if (!data.draftDirty)
          return {
            published: false,
            reason: 'nothing-to-publish',
            liveVersion: data.publishedVersion,
          };
        if (isMcpSpace(workspaceId)) {
          const today = await releasesToday(input.appId);
          const publishes = today.filter((d) => d.get('rolledBackTo') === undefined).length;
          if (
            publishes >= SPACE_LIMITS.publishesPerAppPerDay ||
            today.length >= SPACE_LIMITS.releasesPerAppPerDay
          ) {
            refuse(
              `limit: at most ${SPACE_LIMITS.publishesPerAppPerDay} publishes and ${SPACE_LIMITS.releasesPerAppPerDay} releases (rollbacks included) per app per day. The strings stay saved for the next publish.`,
            );
          }
        }
        const outcome = await leased(
          publishProject(deps.publishDeps(), {
            projectId: input.appId,
            uid: person.uid,
            note: 'Published from the Locapush connector',
          }),
        );
        return {
          published: true,
          version: outcome.version,
          previousVersion: data.publishedVersion,
          diff: outcome.diff,
        };
      }),
  );

  server.registerTool(
    'list_releases',
    {
      title: 'List releases',
      description:
        "Lists an app's last 10 releases, newest first, with version, time, note and, for a rollback, the version it restored. The newest one is live.",
      inputSchema: { appId: APP_ID },
      annotations: READS,
    },
    (input) =>
      counted(0, async () => {
        await app(input.appId);
        const releases = await db
          .collection(`projects/${input.appId}/releases`)
          .orderBy('version', 'desc')
          .limit(10)
          .get();
        return {
          releases: releases.docs.map((d) => {
            const r = d.data() as ReleaseDoc;
            return {
              version: r.version,
              publishedAt: new Date(r.publishedAt.seconds * 1000).toISOString(),
              note: r.note ?? '',
              rolledBackTo: r.rolledBackTo,
            };
          }),
        };
      }),
  );

  server.registerTool(
    'rollback_app',
    {
      title: 'Roll back app',
      description: `Republishes an earlier release as a new live version, which installed apps load at their next launch. Saved strings that differ from it stay as unpublished changes and go out with the next publish. At most ${SPACE_LIMITS.releasesPerAppPerDay} releases per app per day, rollbacks included.`,
      inputSchema: {
        appId: APP_ID,
        toVersion: z.number().int().positive().describe('A version from list_releases'),
      },
      annotations: RELEASES,
    },
    (input) =>
      counted(0, async () => {
        const { workspaceId } = await app(input.appId);
        if (
          isMcpSpace(workspaceId) &&
          (await releasesToday(input.appId)).length >= SPACE_LIMITS.releasesPerAppPerDay
        ) {
          refuse(
            `limit: at most ${SPACE_LIMITS.releasesPerAppPerDay} releases per app per day, rollbacks included.`,
          );
        }
        const outcome = await leased(
          rollbackProject(deps.publishDeps(), {
            projectId: input.appId,
            toVersion: input.toVersion,
            uid: person.uid,
            note: 'Rolled back from the Locapush connector',
          }),
        );
        return {
          version: outcome.version,
          rolledBackTo: input.toVersion,
          unpublishedStrings: outcome.markedDirtyKeys ?? 0,
        };
      }),
  );

  server.registerPrompt(
    'localize_app',
    {
      title: 'Localize an app with Locapush',
      description:
        "Uploads the open app's strings to Locapush, translates them and publishes a release.",
      argsSchema: { languages: z.string().describe('Target languages, e.g. "tr, de"') },
    },
    ({ languages }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Localize this app with Locapush into: ${languages}.`,
              '1. list_apps. If this app is not there, create_app with its platform and source language, then follow the setup steps it returns.',
              "2. Read the app's string files and upload them with sync_strings, at most 500 per call. Where a key name or a printf specifier has to change to fit the string format below, change the code to match.",
              '3. add_languages for any missing language.',
              '4. For each language: get_untranslated, translate the strings yourself, then push_translations. Fix and send again what comes back skipped. Repeat until get_untranslated returns nothing.',
              '5. publish_app once, after the last batch.',
              '6. Report what was published and what was skipped. If a release turns out wrong, list_releases and rollback_app restore an earlier one.',
              STRING_FORMAT,
            ].join('\n'),
          },
        },
      ],
    }),
  );
}
