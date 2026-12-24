import { useState } from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Combobox, type ComboboxOption } from '@/ui/combobox';
import { expectNoAxeViolations, renderInTheme, THEMES } from './helpers';

const LOCALES: ComboboxOption[] = [
  { value: 'en', code: 'en', label: 'English' },
  { value: 'ar', code: 'ar', label: 'Arabic', badge: 'RTL' },
  { value: 'ar-EG', code: 'ar-EG', label: 'Arabic (Egypt)', badge: 'RTL' },
  { value: 'hy', code: 'hy', label: 'Armenian' },
  { value: 'bg', code: 'bg', label: 'Bulgarian' },
  { value: 'tr', code: 'tr', label: 'Turkish', keywords: ['Türkçe'] },
  { value: 'xx', code: 'xx', label: 'Unavailable', disabled: true },
];

function Harness({ onChange }: { onChange?: (value: string) => void }) {
  const [value, setValue] = useState<string | null>('en');
  return (
    <div>
      <span id="source-label">Source language</span>
      <Combobox
        aria-labelledby="source-label"
        options={LOCALES}
        value={value}
        onValueChange={(next) => {
          setValue(next);
          onChange?.(next);
        }}
        searchPlaceholder="Search languages"
      />
      <button type="button">After</button>
    </div>
  );
}

const trigger = () => screen.getByRole('button', { name: /Source language/ });
const search = () => screen.getByRole('combobox', { name: 'Search languages' });
const optionNames = () =>
  within(screen.getByRole('listbox'))
    .getAllByRole('option')
    .map((option) => option.textContent);

describe.each(THEMES)('Combobox (%s)', (theme) => {
  it('renders closed and open with listbox semantics and no axe violations', async () => {
    const user = userEvent.setup();
    const { container } = renderInTheme(<Harness />, theme);
    // The name carries the field AND its value, like a native select.
    expect(trigger()).toHaveAccessibleName('Source language en English');
    expect(trigger()).toHaveAttribute('aria-haspopup', 'listbox');
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    await expectNoAxeViolations(container);

    await user.click(trigger());
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    // The popup portals into the v2 root, not document.body, so it gets v2 tokens.
    expect(screen.getByRole('listbox').closest('[data-ui="v2"]')).toHaveAttribute(
      'data-theme',
      theme,
    );
    expect(search()).toHaveAttribute('aria-controls', screen.getByRole('listbox').id);
    expect(screen.getByRole('option', { name: /English/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expectNoAxeViolations(container);
  });
});

describe('Combobox behaviour', () => {
  it('typing filters, by label, code and hidden keywords', async () => {
    const user = userEvent.setup();
    renderInTheme(<Harness />, 'light');
    await user.click(trigger());
    expect(search()).toHaveFocus();
    await user.keyboard('ar');
    // Code prefix matches rank first: `ar`, `ar-EG`, then names containing "ar".
    expect(optionNames()).toEqual([
      'ar Arabic RTL',
      'ar-EG Arabic (Egypt) RTL',
      'hy Armenian',
      'bg Bulgarian',
    ]);
    await user.clear(search());
    await user.keyboard('türkçe');
    expect(optionNames()).toEqual(['tr Turkish']);
  });

  it('Enter selects the active option, closes, and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderInTheme(<Harness onChange={onChange} />, 'light');
    await user.click(trigger());
    await user.keyboard('turk{Enter}');
    expect(onChange).toHaveBeenCalledWith('tr');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger()).toHaveAccessibleName('Source language tr Turkish');
    expect(trigger()).toHaveFocus();
  });

  it('arrows move the active option (aria-activedescendant) and wrap', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderInTheme(<Harness onChange={onChange} />, 'light');
    // ArrowDown on the closed trigger opens it, like a native select.
    trigger().focus();
    await user.keyboard('{ArrowDown}');
    expect(search()).toHaveFocus();
    const active = () => document.getElementById(search().getAttribute('aria-activedescendant')!);
    expect(active()).toHaveTextContent('English'); // starts on the selected value
    await user.keyboard('{ArrowDown}');
    expect(active()).toHaveTextContent('Arabic');
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(active()).toHaveTextContent('Unavailable'); // wrapped to the end
    await user.keyboard('{Home}');
    expect(active()).toHaveTextContent('English');
    await user.keyboard('{End}{Enter}');
    // The last option is disabled: Enter does nothing and the popup stays open.
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('Escape closes without changing the value and returns focus', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderInTheme(<Harness onChange={onChange} />, 'light');
    await user.click(trigger());
    await user.keyboard('{ArrowDown}{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger()).toHaveFocus();
  });

  it('clicking an option selects it', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderInTheme(<Harness onChange={onChange} />, 'light');
    await user.click(trigger());
    await user.click(screen.getByRole('option', { name: /Armenian/ }));
    expect(onChange).toHaveBeenCalledWith('hy');
  });

  it('says so when nothing matches, and Enter then does nothing', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderInTheme(<Harness onChange={onChange} />, 'light');
    await user.click(trigger());
    await user.keyboard('zzz');
    expect(screen.getByRole('status')).toHaveTextContent('No matches');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(search()).not.toHaveAttribute('aria-controls');
    await user.keyboard('{Enter}');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('accepts aria-label instead of a visible label, and shows the placeholder when empty', () => {
    renderInTheme(
      <Combobox
        aria-label="Platform"
        options={[{ value: 'flutter', label: 'Flutter' }]}
        value={null}
        onValueChange={() => {}}
        placeholder="Choose a platform"
      />,
      'light',
    );
    expect(screen.getByRole('button')).toHaveAccessibleName('Platform Choose a platform');
  });
});
