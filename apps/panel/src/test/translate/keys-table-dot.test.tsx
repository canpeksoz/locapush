/** The green "just translated" dot in Keys v2's table, fed by `useActiveTranslationRun`. */

import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeysTable } from '@/v2/pages/keys/KeysTable';
import { expectNoAxeViolations, renderInTheme, THEMES } from '../ui/helpers';
import { restoreLayout, stubLayout } from '../keys/harness';
import { keysAfterRun } from './fixtures';

beforeEach(stubLayout);
afterEach(restoreLayout);

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));

function renderTable(theme: 'light' | 'dark', just: (keyId: string, locale: string) => boolean) {
  return renderInTheme(
    <KeysTable
      rows={keysAfterRun()}
      sourceLocale="en"
      targets={['tr', 'es', 'de']}
      coverage={{}}
      density="comfortable"
      rowSelection={{}}
      onRowSelectionChange={() => {}}
      onCommit={() => {}}
      onOpenKey={() => {}}
      onTranslateCell={() => {}}
      canEdit
      totalKeys={8}
      isJustTranslated={just}
    />,
    theme,
  );
}

describe.each(THEMES)('%s', (theme) => {
  it('marks exactly the cells the run filled, and says so to a screen reader', async () => {
    const { container } = renderTable(theme, (keyId, locale) => keyId === 'r4' && locale === 'tr');
    const cell = container.querySelector<HTMLElement>('[data-cell="r4::tr"]');
    expect(cell).toHaveAttribute('data-just-translated', 'true');
    expect(cell?.querySelector('[data-dot="just-translated"]')).not.toBeNull();
    expect(cell).toHaveAccessibleName(/Just translated$/);
    // A control: the same row's Spanish cell is auto translated too, but not by this run.
    const other = container.querySelector<HTMLElement>('[data-cell="r4::es"]');
    expect(other).not.toHaveAttribute('data-just-translated');
    expect(other?.querySelector('[data-dot="just-translated"]')).toBeNull();
    expect(screen.getAllByRole('gridcell').length).toBeGreaterThan(0);
    await expectNoAxeViolations(container);
  });
});
