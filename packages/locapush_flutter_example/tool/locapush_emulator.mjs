/**
 * Drive a REAL publish into the Firestore and Storage emulators, so the example
 * app has something to fetch.
 *
 * THE POINT OF THIS FILE IS THAT IT IS NOT A SECOND PUBLISHER. It seeds a
 * project, edits a string and then calls `publishProject` from
 * `functions/src/publish/publish.ts` -- the same function the `publishRelease`
 * callable wraps and the panel's Publish screen invokes. A script that wrote
 * `manifest.json` itself would prove the example app can read bytes this script
 * knows how to write, which is a tautology; the checkpoint is that the app can
 * read what THE PUBLISHER writes.
 *
 * HOW THE TYPESCRIPT GETS HERE. `publishProject` is TypeScript and this is a
 * node script, so the source is bundled with esbuild first -- the same tool,
 * the same externals and the same target as `functions/build.mjs`, which is how
 * the deployed function itself is produced. The output lands in this app's
 * `build/` directory (gitignored) rather than a system temp directory, because
 * `firebase-admin` is marked external and node has to be able to resolve it by
 * walking up from the file's own location to the repo's `node_modules`.
 *
 * EMULATOR ONLY, AND IT CHECKS. Without `FIRESTORE_EMULATOR_HOST` and
 * `FIREBASE_STORAGE_EMULATOR_HOST` the Admin SDK does not fall back to a local
 * emulator: it reaches for real Google Cloud with whatever credentials it
 * finds, and this script deletes bundle objects. `rules-tests/publish-harness.ts`
 * refuses for the same reason and in the same words.
 *
 * Usage (all commands print one JSON object on stdout, notes on stderr):
 *
 *   node tool/locapush_emulator.mjs seed    --project example-app
 *   node tool/locapush_emulator.mjs source  --project example-app --key home.title --text "New copy"
 *   node tool/locapush_emulator.mjs publish --project example-app
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The root eslint config grants node globals to `scripts/**/*.mjs` and to
// `build.mjs` only, and that config is shared by the whole repo. Reaching them
// through `globalThis` -- which IS a language global -- keeps this example
// self-contained instead of widening a lint rule for one directory.
const { argv, env, exit, stderr, stdout } = globalThis.process;

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = dirname(HERE);
const REPO = dirname(dirname(APP));

/** The demo project's shape. The example app's README quotes these locales. */
const SOURCE_LOCALE = 'en';
const LOCALES = ['tr', 'ar'];
const RTL_LOCALES = ['ar'];

/**
 * The publisher's uid. It is recorded on the release document and nothing else;
 * `publishProject` takes a uid rather than a token and does not re-check
 * membership, so no auth emulator is needed to drive it.
 */
const PUBLISHER_UID = 'example-app-publisher';

/**
 * The demo copy, as a panel user would have typed it.
 *
 * `home.greeting` carries a `{name}` placeholder and `cart.items` an ICU plural,
 * because those are the two things `tr` treats differently and an example that
 * only showed plain sentences would not say so.
 */
const KEYS = [
  {
    name: 'home.title',
    en: 'Over-the-air copy',
    tr: 'Havadan gelen metin',
    ar: 'نص يصل عبر الشبكة',
  },
  {
    name: 'home.subtitle',
    en: 'The text on this screen was downloaded, not compiled in.',
    tr: 'Bu ekrandaki yazı indirildi, uygulamaya gömülmedi.',
    ar: 'نص هذه الشاشة جرى تنزيله ولم يُدمج في التطبيق.',
  },
  {
    name: 'home.greeting',
    en: 'Hello, {name}.',
    tr: 'Merhaba, {name}.',
    ar: 'مرحباً يا {name}.',
  },
  {
    name: 'home.direction',
    en: 'This screen reads left to right.',
    tr: 'Bu ekran soldan sağa okunur.',
    ar: 'تُقرأ هذه الشاشة من اليمين إلى اليسار.',
  },
  {
    name: 'cart.items',
    en: '{count, plural, one {# item} other {# items}}',
    tr: '{count, plural, one {# ürün} other {# ürün}}',
    ar: '{count, plural, one {# عنصر} other {# عناصر}}',
  },
  {
    name: 'actions.refresh',
    en: 'Check for new copy',
    tr: 'Yeni metin var mı?',
    ar: 'ابحث عن نص جديد',
  },
];

/** `--flag value`, the same four-option parser `fetch_bundled_assets.dart` uses. */
function options(args) {
  const parsed = {};
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (!argument.startsWith('--')) continue;
    const body = argument.slice(2);
    const equals = body.indexOf('=');
    if (equals !== -1) {
      parsed[body.slice(0, equals)] = body.slice(equals + 1);
    } else if (index + 1 < args.length && !args[index + 1].startsWith('--')) {
      parsed[body] = args[index + 1];
      index += 1;
    } else {
      parsed[body] = '';
    }
  }
  return parsed;
}

/** Fail before touching anything if this process could reach a real backend. */
function assertEmulated() {
  const missing = ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_STORAGE_EMULATOR_HOST'].filter(
    (name) => (env[name] ?? '') === '',
  );
  if (missing.length > 0) {
    throw new Error(
      `${missing.join(' and ')} not set. The Admin SDK would reach for real Google Cloud, and ` +
        'this script deletes bundle objects. Run it under ' +
        '`firebase emulators:exec --only firestore,storage --project demo-locapush "..."`, or ' +
        'export the two hosts against an emulator pair you started yourself.',
    );
  }
}

/**
 * Bundle one TypeScript entry point and import it.
 *
 * `firebase-admin` stays external so this script and the bundled publisher
 * share ONE Admin SDK instance -- two copies would hold two connection pools
 * and, worse, two `initializeApp` registries, so the app this file creates
 * would be invisible to the code it calls.
 */
async function importTypeScript(entryPoint, outputName) {
  const outfile = join(APP, 'build', 'tool', outputName);
  mkdirSync(dirname(outfile), { recursive: true });
  // The JavaScript API and not `.bin/esbuild`: on Windows that file is a shell script node cannot start.
  createRequire(join(REPO, 'functions', 'package.json'))('esbuild').buildSync({
    entryPoints: [entryPoint],
    absWorkingDir: join(REPO, 'functions'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    external: ['firebase-admin', 'firebase-admin/*'],
    outfile,
    logLevel: 'warning',
  });
  return import(pathToFileURL(outfile).href);
}

async function load() {
  assertEmulated();
  const [publish, shared, admin, firestore, storage] = await Promise.all([
    importTypeScript(join(REPO, 'functions', 'src', 'publish', 'publish.ts'), 'publish.mjs'),
    importTypeScript(join(REPO, 'packages', 'shared', 'src', 'index.ts'), 'shared.mjs'),
    import('firebase-admin/app'),
    import('firebase-admin/firestore'),
    import('firebase-admin/storage'),
  ]);

  // The bucket name is the bare project id, matching `rules-tests/
  // publish-harness.ts`: that is what `@firebase/rules-unit-testing` addresses
  // and what the storage emulator serves at `/{bucket}/{object}`.
  const projectId = env.GCLOUD_PROJECT ?? 'demo-locapush';
  const app = admin.initializeApp(
    { projectId, storageBucket: projectId },
    `locapush-example-${String(Date.now())}`,
  );
  return {
    publish,
    shared,
    db: firestore.getFirestore(app),
    bucket: storage.getStorage(app).bucket(projectId),
    Timestamp: firestore.Timestamp,
  };
}

/** Every document in a collection, deleted. Emulator scale: a few hundred at most. */
async function deleteCollection(db, path) {
  const snapshot = await db.collection(path).get();
  for (const doc of snapshot.docs) await doc.ref.delete();
}

/**
 * A project with the demo copy in it, from nothing.
 *
 * IT DELETES THE PROJECT'S BUNDLE DIRECTORY FIRST, which must never happen in
 * production: an app may still hold a manifest naming an old version, and
 * deleting it 404s that app's next fetch. Here it is the point
 * -- a seed has to produce v1 every time, or the README's commands would print
 * a different version number on every run and the committed `assets/locapush/` would
 * stop matching them. `assertEmulated` is what keeps the two worlds apart.
 */
async function seed(context, projectId) {
  const { db, bucket, shared, Timestamp } = context;
  await deleteCollection(db, `projects/${projectId}/keys`);
  await deleteCollection(db, `projects/${projectId}/releases`);
  await deleteCollection(db, `projects/${projectId}/members`);
  await bucket.deleteFiles({ prefix: `bundles/${projectId}/` });

  const now = Timestamp.now();
  await db.doc(`projects/${projectId}`).set({
    name: 'locapush_flutter example',
    platform: 'flutter',
    sourceLocale: SOURCE_LOCALE,
    locales: LOCALES,
    rtlLocales: RTL_LOCALES,
    memberUids: [PUBLISHER_UID],
    keyCount: KEYS.length,
    publishedVersion: shared.NEVER_PUBLISHED_VERSION,
    draftDirty: true,
    autoRetranslateOutdated: shared.DEFAULT_AUTO_RETRANSLATE_OUTDATED,
    mtModel: shared.DEFAULT_MT_MODEL,
    createdAt: now,
    updatedAt: now,
  });
  await db.doc(`projects/${projectId}/members/${PUBLISHER_UID}`).set({
    role: 'admin',
    email: 'example@locapush.com',
  });

  for (const key of KEYS) {
    // Built through `@locapush/shared`'s own transitions rather than assembled by
    // hand, so the fixture is a state the panel could actually have produced:
    // `createKeyState`, then one `editTarget` per locale, which is what leaves
    // a target `reviewed`. A hand-written `status` map is how a fixture ends up
    // shipping a string the real product would have withheld.
    let state = shared.createKeyState({
      sourceLocale: SOURCE_LOCALE,
      locales: LOCALES,
      sourceText: key.en,
    });
    for (const locale of LOCALES) {
      state = shared.editTarget(state, { locale, text: key[locale] });
    }
    await db.doc(`projects/${projectId}/keys/${key.name}`).set({
      name: key.name,
      namespace: shared.namespaceOf(key.name),
      description: '',
      tags: [],
      type: 'text',
      placeholders: [],
      translations: state.translations,
      status: state.status,
      sourceUpdatedAt: now,
      updatedAt: now,
      dirty: true,
      updatedBy: PUBLISHER_UID,
    });
  }

  return { projectId, keys: KEYS.length, sourceLocale: SOURCE_LOCALE, locales: LOCALES };
}

/**
 * Change one key's SOURCE string, the way the panel's editor does.
 *
 * `editSource` rather than a field write: it is the shared transition, so the
 * target locales it outdates here are the ones the panel would have outdated,
 * and an outdated-but-present translation still ships. A raw
 * `translations.en = ...` would publish the same English and a different status
 * map, which is a fixture the product cannot produce.
 */
async function editSourceString(context, projectId, keyName, text) {
  const { db, shared, Timestamp } = context;
  const ref = db.doc(`projects/${projectId}/keys/${keyName}`);
  const snapshot = await ref.get();
  const data = snapshot.data();
  if (data === undefined) throw new Error(`No key "${keyName}" in project "${projectId}".`);

  const result = shared.editSource(
    { translations: data.translations, status: data.status },
    { sourceLocale: SOURCE_LOCALE, text },
  );
  await ref.update({
    translations: result.state.translations,
    status: result.state.status,
    sourceUpdatedAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    dirty: true,
    updatedBy: PUBLISHER_UID,
  });
  await db.doc(`projects/${projectId}`).update({ draftDirty: true });
  return { key: keyName, text, outdatedLocales: result.outdatedLocales };
}

async function main() {
  const command = argv[2];
  const flags = options(argv.slice(3));
  const projectId = flags.project ?? 'example-app';

  const context = await load();
  const deps = { db: context.db, bucket: context.bucket, now: () => new Date() };

  if (command === 'seed') {
    return seed(context, projectId);
  }
  if (command === 'source') {
    if (flags.key === undefined || flags.text === undefined) {
      throw new Error('source needs --key and --text');
    }
    return editSourceString(context, projectId, flags.key, flags.text);
  }
  if (command === 'publish') {
    // The real publisher, called exactly as `callables.ts` calls it once the
    // caller has been authorised.
    return context.publish.publishProject(deps, {
      projectId,
      uid: PUBLISHER_UID,
      note: flags.note ?? 'example app checkpoint',
    });
  }
  throw new Error(`Unknown command "${String(command)}". Expected seed, source or publish.`);
}

main().then(
  (result) => {
    stdout.write(`${JSON.stringify(result)}\n`);
    exit(0);
  },
  (error) => {
    stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    exit(1);
  },
);
