/**
 * Keys for the export suite: English source, Turkish and Arabic targets.
 *
 * Not collected by vitest (no `.test.ts` suffix). Hand-written rather than
 * generated, because the rules under test are about specific stored statuses —
 * a blank cell with an `empty` status, a translated cell whose status entry is
 * missing, a source cell with no status entry at all — and a factory that
 * invented those would hide the very thing the assertions are for.
 */

import type { TranslationStatus } from '@locapush/shared';
import type { KeyRecord } from '@/lib/keys';

export function keyRecord(
  name: string,
  translations: Record<string, string>,
  status: Record<string, TranslationStatus>,
  description = '',
): KeyRecord {
  return {
    id: name.replace(/\./g, '_'),
    name,
    namespace: name.split('.')[0] ?? name,
    description,
    tags: [],
    type: 'text',
    placeholders: [],
    translations,
    status,
    dirty: false,
    updatedBy: 'tester',
  };
}

/**
 * The four keys most export tests share.
 *
 * `app.home.title` — complete in both targets.
 * `app.home.greeting` — a `{name}` placeholder in every locale.
 * `app.stats.rate` — Arabic is stored blank and `empty`; the cell JSON and ARB
 *   must omit and the spreadsheet must keep.
 * `app.paywall.cta` — Turkish is translated but its status entry is missing, so
 *   it reads as `empty` and is dropped; the same document has no `en` status
 *   entry either, which is the source-locale exemption's case.
 */
export const KEYS: readonly KeyRecord[] = [
  keyRecord(
    'app.home.title',
    { en: 'Today', tr: 'Bugün', ar: 'اليوم' },
    { en: 'source', tr: 'reviewed', ar: 'machine' },
    'Home screen large title',
  ),
  keyRecord(
    'app.home.greeting',
    { en: 'Good morning, {name}', tr: 'Günaydın, {name}', ar: 'صباح الخير، {name}' },
    { en: 'source', tr: 'machine', ar: 'machine' },
    'Shown under the title',
  ),
  keyRecord(
    'app.stats.rate',
    { en: 'Completion rate', tr: 'Tamamlanma oranı', ar: '' },
    { en: 'source', tr: 'reviewed', ar: 'empty' },
    '',
  ),
  keyRecord(
    'app.paywall.cta',
    { en: 'Start free trial', tr: 'Ücretsiz deneyin', ar: 'ابدأ الآن' },
    { ar: 'reviewed' },
    'Paywall button',
  ),
];

/** The locale columns the fixture project ships, source first. */
export const LOCALES: readonly string[] = ['en', 'tr', 'ar'];
