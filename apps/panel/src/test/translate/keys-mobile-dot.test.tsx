/** Lane G: the green "just translated" dot on the phone's card list, as the table draws it. */

import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { KeysMobile } from '@/v2/pages/keys/KeysMobile';
import { expectNoAxeViolations, renderInTheme, THEMES } from '../ui/helpers';
import { keysAfterRun } from './fixtures';

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));

function renderCards(theme: 'light' | 'dark', just: (keyId: string, locale: string) => boolean) {
  return renderInTheme(
    <KeysMobile
      keys={keysAfterRun()}
      sourceLocale="en"
      targets={['tr', 'es', 'de']}
      search={(all) => [...all]}
      canEditLocale={() => true}
      isJustTranslated={just}
      onSave={() => {}}
      onReviewed={() => {}}
    />,
    theme,
  );
}

function cardOf(name: string): HTMLElement {
  const card = screen
    .getAllByRole('listitem')
    .find((item) => within(item).queryByText(name, { selector: 'span' }) !== null);
  if (card === undefined) throw new Error(`no card for ${name}`);
  return card;
}

describe.each(THEMES)('%s', (theme) => {
  it('marks exactly the cards whose shown cell the run filled, with a name', async () => {
    const { container } = renderCards(theme, (keyId, locale) => keyId === 'r4' && locale === 'tr');
    const records = keysAfterRun();
    const r4 = records.find((r) => r.id === 'r4')!;
    const r5 = records.find((r) => r.id === 'r5')!;
    // r4's Turkish was filled by this run: a green dot, named for a screen reader.
    const card = cardOf(r4.name);
    expect(card.querySelector('[data-dot="just-translated"]')).not.toBeNull();
    expect(within(card).getByRole('img', { name: 'Just translated' })).toBeInTheDocument();
    // Control: r5's Turkish is auto translated too, but not by this run.
    expect(cardOf(r5.name).querySelector('[data-dot="just-translated"]')).toBeNull();
    await expectNoAxeViolations(container);
  });
});
