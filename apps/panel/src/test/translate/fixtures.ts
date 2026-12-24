/**
 * The Translate artboard's rows (design/export/design/artboards/Translate.dc.html, `R`), as keys.
 *
 * Shown columns tr, es, de; the selection is r1, r2, r4, r5, as the artboard pre-selects. `credits.
 * remaining` is the plural key whose Turkish and German cells "need plural forms".
 */

import type { ProjectDoc, TranslationRunDoc, TranslationStatus } from '@locapush/shared';
import { toKeyRecord, type KeyRecord } from '@/lib/keys';

const ZERO = { seconds: 0, nanoseconds: 0 };

export const PROJECT_ID = 'cobalt';

/** 52 target locales, like the artboard's "All · 52": the three shown plus 49 more. */
export const ALL_TARGETS: string[] = [
  'tr',
  'es',
  'de',
  ...[
    'fr',
    'it',
    'pt',
    'nl',
    'sv',
    'da',
    'fi',
    'nb',
    'pl',
    'cs',
    'sk',
    'hu',
    'ro',
    'bg',
    'el',
    'uk',
    'ru',
    'ja',
    'ko',
    'zh-Hans',
    'zh-Hant',
    'th',
    'vi',
    'id',
    'ms',
    'hi',
    'bn',
    'ar',
    'he',
    'fa',
    'ur',
    'sw',
    'ca',
    'hr',
    'sr',
    'sl',
    'lt',
    'lv',
    'et',
    'is',
    'ga',
    'cy',
    'eu',
    'gl',
    'af',
    'tl',
    'ta',
    'te',
    'mr',
  ],
];

export function projectFixture(overrides: Partial<ProjectDoc> = {}): ProjectDoc {
  return {
    name: 'Cobalt',
    platform: 'flutter',
    sourceLocale: 'en',
    locales: ALL_TARGETS,
    rtlLocales: [],
    memberUids: ['u1'],
    keyCount: 8,
    publishedVersion: 3,
    draftDirty: false,
    autoRetranslateOutdated: false,
    mtModel: 'claude-sonnet-5',
    createdAt: ZERO,
    updatedAt: ZERO,
    mtProviderChain: ['deepl', 'google'],
    ...overrides,
  };
}

type Cell = [string, TranslationStatus];

function key(
  id: string,
  name: string,
  en: string,
  cells: { tr: Cell; es: Cell; de: Cell },
  type: 'text' | 'plural' = 'text',
): KeyRecord {
  return toKeyRecord(id, {
    name,
    type,
    translations: { en, tr: cells.tr[0], es: cells.es[0], de: cells.de[0] },
    status: { en: 'source', tr: cells.tr[1], es: cells.es[1], de: cells.de[1] },
    dirty: false,
  });
}

export function designKeys(): KeyRecord[] {
  return [
    key('r1', 'auth.migration.failed', 'Signed in, but your credits could not be moved.', {
      tr: ['Giriş yaptınız, ancak kredileriniz taşınamadı.', 'machine'],
      es: ['', 'empty'],
      de: ['', 'empty'],
    }),
    key(
      'r2',
      'credits.remaining',
      '{count, plural, one{{count} credit left} other{{count} credits left}}',
      {
        tr: ['', 'empty'],
        es: ['Te quedan {count} créditos', 'machine'],
        de: ['', 'empty'],
      },
      'plural',
    ),
    key('r3', 'onboarding.step_two.title', 'Pick a style', {
      tr: ['Bir stil seç', 'reviewed'],
      es: ['', 'empty'],
      de: ['', 'empty'],
    }),
    key('r4', 'paywall.trial.footer', 'Cancel anytime.', {
      tr: ['', 'empty'],
      es: ['', 'empty'],
      de: ['', 'empty'],
    }),
    key('r5', 'paywall.trial.badge', '7 days free', {
      tr: ['', 'empty'],
      es: ['', 'empty'],
      de: ['Kostenlos testen', 'reviewed'],
    }),
    key('r6', 'settings.account.export', 'Export my data', {
      tr: ['', 'empty'],
      es: ['', 'empty'],
      de: ['', 'empty'],
    }),
    key('r7', 'settings.account.delete', 'Delete account', {
      tr: ['Hesabı sil', 'machine'],
      es: ['Eliminar cuenta', 'machine'],
      de: ['', 'empty'],
    }),
    key('r8', 'share.sheet.title', 'Share your result', {
      tr: ['', 'empty'],
      es: ['', 'empty'],
      de: ['', 'empty'],
    }),
  ];
}

export const SELECTED = ['r1', 'r2', 'r4', 'r5'];
export const SHOWN = ['tr', 'es', 'de'];

/** The keys after the artboard's run: the `fill` column written as auto translated. */
export function keysAfterRun(): KeyRecord[] {
  const fill: Record<string, Partial<Record<'tr' | 'es' | 'de', string>>> = {
    r1: {
      es: 'Has iniciado sesión, pero no pudimos mover tus créditos.',
      de: 'Angemeldet, aber deine Credits konnten nicht übertragen werden.',
    },
    r4: {
      tr: 'İstediğin zaman iptal et.',
      es: 'Cancela cuando quieras.',
      de: 'Jederzeit kündbar.',
    },
    r5: { tr: '7 gün ücretsiz', es: '7 días gratis' },
  };
  return designKeys().map((record) => {
    const cells = fill[record.id];
    if (cells === undefined) return record;
    const next = {
      ...record,
      translations: { ...record.translations },
      status: { ...record.status },
    };
    for (const [locale, text] of Object.entries(cells)) {
      next.translations[locale] = text;
      next.status[locale] = 'machine';
    }
    next.dirty = true;
    return next;
  });
}

export function runDoc(overrides: Partial<TranslationRunDoc> = {}): TranslationRunDoc {
  return {
    status: 'running',
    createdBy: 'u1',
    createdAt: ZERO,
    updatedAt: ZERO,
    scope: { locales: SHOWN, mode: 'missing', overwriteReviewed: false, keyIds: SELECTED },
    total: 9,
    done: 0,
    skipped: 2,
    failed: 0,
    skippedPlural: 2,
    batches: 0,
    perLocale: {
      tr: { total: 3, done: 0, skipped: 1, failed: 0 },
      es: { total: 3, done: 0, skipped: 0, failed: 0 },
      de: { total: 3, done: 0, skipped: 1, failed: 0 },
    },
    publishedVersionAtStart: 3,
    characters: 120,
    ...overrides,
  };
}
