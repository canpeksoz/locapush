/**
 * Seed the Firestore emulator with a project and generated keys.
 *
 *   pnpm seed                  # 1,284 keys, the size the design mocks up
 *   pnpm seed --keys 5000      # the size the build document says must stay smooth
 *   pnpm seed --keys 200 --locales 8
 *
 * Talks to the EMULATOR only. It refuses to run without FIRESTORE_EMULATOR_HOST,
 * because a script that can silently write 5,000 documents into production is a
 * script that eventually will.
 *
 * The generated content is deliberately realistic rather than uniform: mixed
 * statuses per locale, real Turkish and Arabic sentences, placeholders, plural
 * ICU strings, and namespaces of very different sizes. Uniform fixtures hide
 * exactly the problems this data is meant to expose — a grid that is smooth on
 * 5,000 identical short strings can still stutter on real ones.
 */
import { randomUUID } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { bootstrapWorkspace } from './bootstrap-workspace.mjs';

const EMULATOR = process.env.FIRESTORE_EMULATOR_HOST;
if (!EMULATOR) {
  console.error(
    'Refusing to run: FIRESTORE_EMULATOR_HOST is not set.\n' +
      'Start the emulators (pnpm dev) and run this through `pnpm seed`, which sets it.',
  );
  process.exit(1);
}

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = Number(process.argv[i + 1]);
  return Number.isFinite(value) ? value : fallback;
}

const KEY_COUNT = arg('keys', 1284);
const LOCALE_COUNT = arg('locales', 55);
const PROJECT_ID = process.env.SEED_PROJECT_ID ?? 'seeded-project';
const OWNER_UID = process.env.SEED_OWNER_UID ?? 'seed-owner-uid';
const OWNER_EMAIL = process.env.SEED_OWNER_EMAIL ?? 'seed@locapush.com';

const ALL_LOCALES = [
  ['tr', false],
  ['ar', true],
  ['he', true],
  ['fa', true],
  ['ur', true],
  ['de', false],
  ['fr', false],
  ['es', false],
  ['pt-BR', false],
  ['it', false],
  ['nl', false],
  ['pl', false],
  ['ru', false],
  ['uk', false],
  ['cs', false],
  ['sk', false],
  ['hu', false],
  ['ro', false],
  ['bg', false],
  ['el', false],
  ['sv', false],
  ['da', false],
  ['fi', false],
  ['nb', false],
  ['hr', false],
  ['sr', false],
  ['sl', false],
  ['lt', false],
  ['lv', false],
  ['et', false],
  ['ca', false],
  ['id', false],
  ['ms', false],
  ['vi', false],
  ['th', false],
  ['ko', false],
  ['ja', false],
  ['zh-Hans', false],
  ['zh-Hant', false],
  ['hi', false],
  ['bn', false],
  ['ta', false],
  ['te', false],
  ['mr', false],
  ['gu', false],
  ['kn', false],
  ['ml', false],
  ['pa', false],
  ['si', false],
  ['ne', false],
  ['km', false],
  ['my', false],
  ['sw', false],
  ['am', false],
  ['af', false],
];

const NAMESPACES = [
  ['app.home', 90],
  ['app.settings', 140],
  ['app.paywall', 60],
  ['app.stats', 70],
  ['screens.onboarding', 110],
  ['common.actions', 40],
  ['common.errors', 55],
  ['app.profile', 80],
];

const NOUNS = [
  'streak',
  'habit',
  'reminder',
  'goal',
  'session',
  'badge',
  'plan',
  'note',
  'chart',
  'trial',
];
const VERBS = ['start', 'finish', 'skip', 'edit', 'share', 'restore', 'archive', 'rename'];
const EN = [
  'Today',
  'Good morning, {name}',
  'No habits yet. Create your first one.',
  'Start free trial',
  '{price} per year. Cancel anytime.',
  'Something went wrong. Check your connection.',
  'Reminders',
  'Small daily actions compound into big results.',
  'Build habits that stick',
  '{rate}% completion',
  'Best streak: {count} days',
  'Save',
  'Track your progress',
];
const TR = [
  'Bugün',
  'Günaydın, {name}',
  'Henüz alışkanlık yok. İlkini oluştur.',
  'Ücretsiz denemeyi başlat',
  'Yılda {price}. İstediğiniz zaman iptal edin.',
  'Bir şeyler ters gitti. Bağlantını kontrol et.',
  'Hatırlatıcılar',
  'Küçük günlük adımlar büyük sonuçlara dönüşür.',
  'Kalıcı alışkanlıklar edinin',
  '%{rate} tamamlama',
  'En iyi seri: {count} gün',
  'Kaydet',
  'İlerlemeni takip et',
];
const AR = [
  'اليوم',
  'صباح الخير، {name}',
  'لا توجد عادات بعد. أنشئ أولى عاداتك.',
  'ابدأ التجربة المجانية',
  '{price} سنويًا. ألغِ في أي وقت.',
  'حدث خطأ ما. تحقق من اتصالك.',
  'التذكيرات',
  'الأفعال اليومية الصغيرة تتراكم إلى نتائج كبيرة.',
  'اكتسب عادات تدوم',
  'إكمال {rate}%',
  'أفضل سلسلة: {count} أيام',
  'حفظ',
  'تتبّع تقدمك',
];

// A deterministic generator, so two runs produce the same tree and a slow
// render can be compared against the same data rather than new noise.
let seed = 20260909;
function rnd() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}
const pick = (list) => list[Math.floor(rnd() * list.length)];

const locales = ALL_LOCALES.slice(0, LOCALE_COUNT).map(([code]) => code);
const rtlLocales = ALL_LOCALES.slice(0, LOCALE_COUNT)
  .filter(([, rtl]) => rtl)
  .map(([code]) => code);
const SOURCE = 'en';

function statusFor(locale) {
  const r = rnd();
  // Roughly the distribution the design shows: mostly machine, a fifth empty,
  // a little reviewed, a sliver outdated.
  if (locale === 'tr') return r < 0.55 ? 'reviewed' : r < 0.9 ? 'machine' : 'outdated';
  if (r < 0.17) return 'empty';
  if (r < 0.86) return 'machine';
  if (r < 0.97) return 'reviewed';
  return 'outdated';
}

function textFor(locale, index) {
  const i = index % EN.length;
  if (locale === 'tr') return TR[i];
  if (locale === 'ar' || locale === 'he' || locale === 'fa' || locale === 'ur') return AR[i];
  return `${EN[i]} [${locale}]`;
}

function makeKey(index) {
  const [namespace] = pick(NAMESPACES);
  const name = `${namespace}.${pick(VERBS)}_${pick(NOUNS)}_${index}`;
  const isPlural = index % 23 === 0;
  const sourceText = isPlural
    ? '{count, plural, one{{count} day streak} other{{count} day streak}}'
    : EN[index % EN.length];

  const translations = { [SOURCE]: sourceText };
  const status = { [SOURCE]: 'source' };
  for (const locale of locales) {
    const s = statusFor(locale);
    status[locale] = s;
    translations[locale] = s === 'empty' ? '' : textFor(locale, index);
  }

  const placeholders = [];
  for (const match of sourceText.matchAll(/\{(\w+)\}/g)) {
    const placeholderName = match[1];
    if (placeholderName === 'count') placeholders.push({ name: 'count', type: 'int' });
    else if (placeholderName === 'rate') placeholders.push({ name: 'rate', type: 'double' });
    else placeholders.push({ name: placeholderName, type: 'string' });
  }

  return {
    name,
    namespace: namespace.split('.')[0],
    description: `Generated fixture ${index} in ${namespace}`,
    tags: [namespace.split('.').pop()],
    type: isPlural ? 'plural' : 'text',
    placeholders: placeholders.filter((p, i, all) => all.findIndex((o) => o.name === p.name) === i),
    translations,
    status,
    sourceUpdatedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: OWNER_UID,
    dirty: rnd() < 0.02,
  };
}

initializeApp({ projectId: process.env.GCLOUD_PROJECT ?? 'demo-locapush' });
const db = getFirestore();

/**
 * Everyone who has signed in to the Auth emulator becomes a member.
 *
 * Without this the seeded project is invisible: since Item 1 the projects list is
 * the projects of the user's workspaces, which the bootstrap below derives from
 * these legacy membership documents, and the uid the emulator minted
 * for you is not knowable from here. Asking the Auth emulator who exists is the
 * only way to make a seeded project appear without copying a uid by hand.
 */
async function emulatorUids() {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099';
  const project = process.env.GCLOUD_PROJECT ?? 'demo-locapush';
  try {
    const response = await fetch(
      `http://${host}/identitytoolkit.googleapis.com/v1/projects/${project}/accounts:query`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    if (!response.ok) return [];
    const body = await response.json();
    return (body.userInfo ?? []).map((user) => user.localId).filter((uid) => uid);
  } catch {
    // The Auth emulator may simply not be running; the seed still works.
    return [];
  }
}

const signedInUids = await emulatorUids();
const memberUids = [...new Set([OWNER_UID, ...signedInUids])];

const started = Date.now();
const projectRef = db.doc(`projects/${PROJECT_ID}`);
await projectRef.set({
  name: `Seeded — ${KEY_COUNT.toLocaleString('en-US')} keys`,
  platform: 'flutter',
  sourceLocale: SOURCE,
  locales,
  rtlLocales,
  memberUids,
  publishedVersion: 0,
  draftDirty: true,
  keyCount: KEY_COUNT,
  autoRetranslateOutdated: false,
  mtModel: 'claude-sonnet-5',
  createdAt: FieldValue.serverTimestamp(),
  updatedAt: FieldValue.serverTimestamp(),
});
/*
 * A membership document for EVERY uid in memberUids, never just the owner.
 * The two have to move together: `memberUids` is what the projects-list query
 * filters on, and `members/{uid}` is what the `get` rule checks. Writing only
 * one of them produces a project that appears in the list and then returns
 * permission-denied when opened -- which is exactly what this script did on its
 * first run, and exactly the drift `addMemberWrites` exists to prevent.
 */
for (const uid of memberUids) {
  await projectRef
    .collection('members')
    .doc(uid)
    .set({ role: 'admin', email: uid === OWNER_UID ? OWNER_EMAIL : `${uid}@locapush.com` });
}
/*
 * Item 1: the legacy documents above grant nothing; access is the workspace membership. Run the
 * production bootstrap over them, as production does before the rules deploy: every member above
 * becomes a member of `workspaces/operator` (existing memberships are never changed) and the
 * project is filed under it.
 */
await bootstrapWorkspace(db, { apply: true, now: new Date() });

// Firestore caps a batch at 500 writes.
let written = 0;
const names = new Set();
while (written < KEY_COUNT) {
  const batch = db.batch();
  const size = Math.min(500, KEY_COUNT - written);
  for (let i = 0; i < size; i += 1) {
    const key = makeKey(written + i);
    // The document id IS the key name, so a collision would silently overwrite.
    const id = names.has(key.name) ? `${key.name}_${randomUUID().slice(0, 4)}` : key.name;
    names.add(id);
    batch.set(projectRef.collection('keys').doc(id), { ...key, name: id });
  }
  await batch.commit();
  written += size;
  process.stdout.write(
    `\r  ${written.toLocaleString('en-US')} / ${KEY_COUNT.toLocaleString('en-US')} keys`,
  );
}

const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(
  `\nSeeded projects/${PROJECT_ID}: ${written.toLocaleString('en-US')} keys x ${locales.length} locales in ${seconds}s.` +
    `\nMembers: ${memberUids.join(', ')}` +
    (signedInUids.length === 0
      ? '\nNo Auth emulator users found, so only the synthetic owner is a member: sign in first,' +
        '\nthen re-run `pnpm seed` and the project will appear in your projects list.'
      : `\nOpen /p/${PROJECT_ID}/keys.`),
);
