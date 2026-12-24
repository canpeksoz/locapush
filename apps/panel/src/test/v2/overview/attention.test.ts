import { describe, expect, it, vi } from 'vitest';
import { toKeyRecord } from '@/lib/keys';
import { localeStats, projectTotals } from '@/v2/pages/overview/model';
import { v2KeyDoc } from '../../v2-keys/harness';

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));

const project = { locales: ['en', 'tr', 'de'], sourceLocale: 'en' };

/**
 * Found in production on 2026-11-19: Cobalt's Overview said "Needs you 672" with 0 missing,
 * because an import filled the plural cells the worker had marked unroutable and an import, like a
 * person's edit, clears no mark. The grid already reads a mark as spent once the cell is filled
 * (`liveMarks`); the Overview and the Auto translation card counted the raw mark.
 */
describe('Overview attention counts only live worker marks', () => {
  const filled = toKeyRecord(
    'k.items',
    v2KeyDoc({
      name: 'k.items',
      en: '{count, plural, one {1 item} other {{count} items}}',
      cells: { tr: ['{count, plural, one {{count} öğe} other {{count} öğe}}', 'reviewed'] },
      mtUnroutable: { tr: 'plural', de: 'plural' },
    }),
  );

  it('does not count a marked cell a person or an import already filled', () => {
    const tr = localeStats([filled], project).find((row) => row.locale === 'tr')!;
    expect(tr.missing).toBe(0);
    expect(tr.attention).toBe(0);
  });

  it('still counts a marked cell that is still a hole (control)', () => {
    const de = localeStats([filled], project).find((row) => row.locale === 'de')!;
    expect(de.missing).toBe(1);
    expect(de.attention).toBe(1);
  });

  it('carries the same rule into the project totals', () => {
    expect(projectTotals([filled], localeStats([filled], project)).attention).toBe(1);
  });
});
