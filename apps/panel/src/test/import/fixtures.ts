/**
 * Fixtures for the import suite: a real project and real stored keys, with
 * Turkish and Arabic content, placeholders and an ICU plural.
 *
 * Not collected by vitest (no `.test.ts` suffix) and deliberately hand-written
 * rather than generated — the diff tests are about specific stored statuses,
 * and a factory that invented them would hide the very thing under test.
 */

import type { TranslationStatus } from '@locapush/shared';
import type { ExistingKey } from '@/lib/import/diff';
import type { ImportProject } from '@/lib/import/mapping';

/** English source, Turkish and Arabic targets — artboard `2e`'s project. */
export const PROJECT: ImportProject = {
  sourceLocale: 'en',
  locales: ['tr', 'ar'],
};

export function existingKey(
  name: string,
  translations: Record<string, string>,
  status: Record<string, TranslationStatus>,
  description = '',
): ExistingKey {
  return { id: name.replace(/\./g, '_'), name, description, translations, status };
}

/**
 * The stored keys the diff tests compare against.
 *
 * `app.home.title` — reviewed Turkish, machine Arabic.
 * `app.home.greeting` — a `{name}` placeholder in every locale.
 * `app.home.streak_count` — an ICU plural with `{count}`.
 * `app.stats.completion_rate` — Turkish machine, Arabic empty.
 * `app.paywall.cta` — reviewed in both targets.
 */
export const EXISTING_KEYS: ExistingKey[] = [
  existingKey(
    'app.home.title',
    { en: 'Today', tr: 'Bugün', ar: 'اليوم' },
    { en: 'source', tr: 'reviewed', ar: 'machine' },
    'Home screen large title',
  ),
  existingKey(
    'app.home.greeting',
    { en: 'Good morning, {name}', tr: 'Günaydın, {name}', ar: 'صباح الخير، {name}' },
    { en: 'source', tr: 'machine', ar: 'machine' },
    'Shown under title',
  ),
  existingKey(
    'app.home.streak_count',
    {
      en: '{count, plural, one{{count} day streak} other{{count} day streak}}',
      tr: '{count, plural, one{{count} günlük seri} other{{count} günlük seri}}',
      ar: '',
    },
    { en: 'source', tr: 'reviewed', ar: 'empty' },
    'Streak counter, plural',
  ),
  existingKey(
    'app.stats.completion_rate',
    { en: '{rate}% completion', tr: '%{rate} tamamlama', ar: '' },
    { en: 'source', tr: 'machine', ar: 'empty' },
    'Stats card label',
  ),
  existingKey(
    'app.paywall.cta',
    { en: 'Start free trial', tr: 'Ücretsiz denemeyi başlat', ar: 'ابدأ التجربة المجانية' },
    { en: 'source', tr: 'reviewed', ar: 'reviewed' },
    'Primary paywall button',
  ),
];
