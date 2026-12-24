/**
 * The Cobalt-like fixture: one project, 50 keys, 6 locales, three published versions.
 *
 * ONE DEFINITION, THREE READERS, and that is why it is a module and not a block inside a script:
 *
 *   - `scripts/seed-cobalt.mjs` writes it into the emulator suite and publishes v1, v2 and v3
 *     through the real `publishRelease` callable, which is what `pnpm test:e2e` starts from;
 *   - `functions/test/publish/bundle-contract.test.ts` renders it through the pure bundle builder
 *     and pins the bytes;
 *   - `rules-tests/bundle-contract.test.ts` publishes it through `publishProject` against the
 *     Firestore and Storage emulators and pins what an app downloads.
 *
 * If the three disagreed about what "the seed project" is, a contract snapshot could pass while
 * the e2e suite ran against something else. So the content is generated here, deterministically
 * (no clock, no randomness), and nothing else invents keys.
 *
 * WHAT IT CONTAINS, as the redesign brief (section 5, M0.2) asks: 50 keys; 6 locales (`en` source
 * plus `tr`, `es`, `de`, `fr`, `ar`, with `ar` right-to-left); two plural keys; one text key with a
 * placeholder; versions v1 to v3, where v1 has 46 keys, v2 adds the four special keys, and v3
 * edits three Spanish strings and reviews two Turkish ones. Some cells are deliberately empty so
 * the bundle exercises the "an empty cell is omitted" rule.
 *
 * Plain JavaScript with a `.d.mts` beside it, because the seed runs under bare `node` and the two
 * test suites are TypeScript.
 */

export const COBALT_PROJECT_ID = 'cobalt';

export const COBALT_PROJECT = {
  name: 'Cobalt',
  platform: 'flutter',
  sourceLocale: 'en',
  locales: ['tr', 'es', 'de', 'fr', 'ar'],
  rtlLocales: ['ar'],
  // Claude only, and with no credential in any emulator, so the engine reports itself
  // unavailable and nothing in a local run can reach a real translation API. Google in the default
  // chain would authenticate with whatever Application Default Credentials the machine holds.
  mtProviderChain: ['claude'],
  mtModel: 'claude-sonnet-5',
  autoRetranslateOutdated: false,
};

/** The seeded user. A Google account in the Auth emulator, inside the allowed domain. */
export const COBALT_USER = {
  email: 'golden@locapush.com',
  displayName: 'Golden Path',
  // The `sub` of the unsigned Google id token the Auth emulator accepts. Fixed, so a second seed
  // run signs the SAME account in instead of minting a new uid.
  googleSub: 'cobalt-golden-path-0001',
};

const NAMESPACES = ['home', 'settings', 'paywall', 'onboarding', 'errors'];
const NOUNS = ['title', 'subtitle', 'button', 'hint', 'label', 'caption', 'empty', 'footer', 'cta'];

const SOURCE = [
  'Today',
  'Your progress',
  'Start free trial',
  'Something went wrong',
  'Save',
  'Cancel',
  'Reminders',
  'Build habits that stick',
  'Try again',
  'Welcome back',
];
const TR = [
  'Bugün',
  'İlerlemen',
  'Ücretsiz denemeyi başlat',
  'Bir şeyler ters gitti',
  'Kaydet',
  'İptal',
  'Hatırlatıcılar',
  'Kalıcı alışkanlıklar edin',
  'Tekrar dene',
  'Tekrar hoş geldin',
];
const ES = [
  'Hoy',
  'Tu progreso',
  'Empezar prueba gratis',
  'Algo salió mal',
  'Guardar',
  'Cancelar',
  'Recordatorios',
  'Crea hábitos duraderos',
  'Reintentar',
  'Bienvenido de nuevo',
];
const AR = [
  'اليوم',
  'تقدّمك',
  'ابدأ التجربة المجانية',
  'حدث خطأ ما',
  'حفظ',
  'إلغاء',
  'التذكيرات',
  'اكتسب عادات تدوم',
  'حاول مرة أخرى',
  'مرحبًا بعودتك',
];

function textFor(locale, i) {
  const n = i % SOURCE.length;
  if (locale === 'en') return SOURCE[n];
  if (locale === 'tr') return TR[n];
  if (locale === 'es') return ES[n];
  if (locale === 'ar') return AR[n];
  return `${SOURCE[n]} (${locale})`;
}

/**
 * The status of one target cell, by position, so every status the panel shows is present and the
 * bundle has empty cells to omit. Turkish is mostly reviewed; French and Arabic have holes.
 */
function statusFor(locale, i) {
  if (locale === 'fr' && i % 5 === 0) return 'empty';
  if (locale === 'ar' && i % 4 === 0) return 'empty';
  if (locale === 'de' && i % 9 === 0) return 'empty';
  if (locale === 'tr') return i % 3 === 0 ? 'machine' : 'reviewed';
  return i % 2 === 0 ? 'reviewed' : 'machine';
}

function plainKey(i) {
  const namespace = NAMESPACES[i % NAMESPACES.length];
  const name = `${namespace}.${NOUNS[Math.floor(i / NAMESPACES.length) % NOUNS.length]}_${String(i).padStart(2, '0')}`;
  const translations = { en: textFor('en', i) };
  const status = { en: 'source' };
  for (const locale of COBALT_PROJECT.locales) {
    const s = statusFor(locale, i);
    status[locale] = s;
    translations[locale] = s === 'empty' ? '' : textFor(locale, i);
  }
  return {
    name,
    namespace,
    description: `Cobalt fixture string ${String(i)}`,
    tags: [namespace],
    type: 'text',
    placeholders: [],
    translations,
    status,
  };
}

/** The four keys v2 adds: one placeholder key, two plurals, one ordinary string. */
function v2Keys() {
  const empty = (locales) => Object.fromEntries(locales.map((l) => [l, '']));
  return [
    {
      name: 'home.greeting',
      namespace: 'home',
      description: 'Greeting on the home screen; {name} is the first name.',
      tags: ['home'],
      type: 'text',
      placeholders: [{ name: 'name', type: 'string' }],
      translations: {
        en: 'Good morning, {name}',
        tr: 'Günaydın, {name}',
        es: 'Buenos días, {name}',
        de: 'Guten Morgen, {name}',
        fr: 'Bonjour, {name}',
        ar: 'صباح الخير، {name}',
      },
      status: {
        en: 'source',
        tr: 'reviewed',
        es: 'machine',
        de: 'machine',
        fr: 'machine',
        ar: 'machine',
      },
    },
    {
      name: 'stats.streak_days',
      namespace: 'stats',
      description: 'Streak length.',
      tags: ['stats'],
      type: 'plural',
      placeholders: [{ name: 'count', type: 'int' }],
      translations: {
        en: '{count, plural, one{# day streak} other{# day streak}}',
        tr: '{count, plural, one{# günlük seri} other{# günlük seri}}',
        es: '{count, plural, one{racha de # día} other{racha de # días}}',
        de: '{count, plural, one{# Tag in Folge} other{# Tage in Folge}}',
        ...empty(['fr', 'ar']),
      },
      status: {
        en: 'source',
        tr: 'reviewed',
        es: 'machine',
        de: 'machine',
        fr: 'empty',
        ar: 'empty',
      },
    },
    {
      name: 'stats.habits_done',
      namespace: 'stats',
      description: 'Habits completed today.',
      tags: ['stats'],
      type: 'plural',
      placeholders: [{ name: 'count', type: 'int' }],
      translations: {
        en: '{count, plural, one{# habit done} other{# habits done}}',
        tr: '{count, plural, one{# alışkanlık tamam} other{# alışkanlık tamam}}',
        es: '{count, plural, one{# hábito hecho} other{# hábitos hechos}}',
        ...empty(['de', 'fr', 'ar']),
      },
      status: { en: 'source', tr: 'machine', es: 'machine', de: 'empty', fr: 'empty', ar: 'empty' },
    },
    {
      name: 'settings.reminder_time',
      namespace: 'settings',
      description: 'Label for the reminder time picker.',
      tags: ['settings'],
      type: 'text',
      placeholders: [],
      translations: {
        en: 'Reminder time',
        tr: 'Hatırlatma saati',
        es: 'Hora del recordatorio',
        de: 'Erinnerungszeit',
        fr: 'Heure du rappel',
        ar: 'وقت التذكير',
      },
      status: {
        en: 'source',
        tr: 'machine',
        es: 'machine',
        de: 'machine',
        fr: 'machine',
        ar: 'machine',
      },
    },
  ];
}

const PLAIN_KEY_COUNT = 46;

/**
 * The key documents of one published version, without timestamps or `dirty`, which the writer
 * adds. Sorted by name so every reader iterates them in the same order.
 *
 * @param {1 | 2 | 3} stage
 */
export function cobaltKeys(stage) {
  if (stage !== 1 && stage !== 2 && stage !== 3)
    throw new Error(`no Cobalt stage ${String(stage)}`);
  const keys = Array.from({ length: PLAIN_KEY_COUNT }, (_, i) => plainKey(i));
  if (stage >= 2) keys.push(...v2Keys());
  if (stage >= 3) {
    // Three Spanish edits and two Turkish reviews: what a working week between releases looks like.
    for (const key of keys.slice(0, 3)) {
      key.translations.es = `${key.translations.es}!`;
      key.status.es = 'reviewed';
    }
    for (const name of ['stats.habits_done', 'settings.reminder_time']) {
      const key = keys.find((k) => k.name === name);
      key.status.tr = 'reviewed';
    }
  }
  return keys.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The latest version the fixture defines. */
export const COBALT_STAGES = 3;
