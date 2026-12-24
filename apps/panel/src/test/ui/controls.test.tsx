import { useState } from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AddFilterButton, FilterChip } from '@/ui/filter-chip';
import { SegmentedControl } from '@/ui/segmented';
import { expectNoAxeViolations, renderInTheme, THEMES } from './helpers';

const STATUS_TABS = [
  { value: 'all', label: 'All', count: 544 },
  { value: 'review', label: 'To review', count: 12 },
  { value: 'missing', label: 'Missing', count: 3 },
] as const;

function Segmented({ onChange }: { onChange?: (value: string) => void }) {
  const [value, setValue] = useState<string>('all');
  return (
    <SegmentedControl
      aria-label="Status"
      options={STATUS_TABS}
      value={value}
      onValueChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

describe.each(THEMES)('SegmentedControl and FilterChip (%s)', (theme) => {
  it('render with a named group, a pressed option, and no axe violations', async () => {
    const { container } = renderInTheme(
      <div>
        <Segmented />
        <FilterChip field="Status" value="Auto translated" onRemove={() => {}} />
        <FilterChip field="Tag" value="onboarding" onRemove={() => {}} />
        <AddFilterButton />
      </div>,
      theme,
    );
    expect(screen.getByRole('radiogroup', { name: 'Status' })).toBeInTheDocument();
    const pressed = screen
      .getAllByRole('radio')
      .filter((item) => item.getAttribute('aria-checked') === 'true');
    expect(pressed.map((item) => item.textContent)).toEqual(['All 544']);
    expect(
      screen.getByRole('button', { name: 'Remove filter Status: Auto translated' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add filter' })).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});

describe('SegmentedControl behaviour', () => {
  it('arrow keys move focus between options; Enter and Space select', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderInTheme(<Segmented onChange={onChange} />, 'light');
    await user.tab();
    expect(screen.getByRole('radio', { name: /All/ })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: /To review/ })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('review');
    await user.keyboard('{ArrowRight} ');
    expect(onChange).toHaveBeenLastCalledWith('missing');
    expect(screen.getByRole('radio', { name: /Missing/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('clicking the selected option again keeps it selected (never zero selected)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderInTheme(<Segmented onChange={onChange} />, 'light');
    await user.click(screen.getByRole('radio', { name: /All/ }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: /All/ })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('FilterChip behaviour', () => {
  it('removes on click, Enter, Backspace and Delete on its button', async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    renderInTheme(<FilterChip field="Tag" value="auth" onRemove={onRemove} />, 'light');
    const remove = screen.getByRole('button', { name: 'Remove filter Tag: auth' });
    await user.click(remove);
    await user.keyboard('{Enter}');
    await user.keyboard('{Backspace}');
    await user.keyboard('{Delete}');
    expect(onRemove).toHaveBeenCalledTimes(4);
  });

  it('names the remove button from valueText when the value is not a string', () => {
    renderInTheme(
      <FilterChip
        field="Status"
        value={<em>Reviewed</em>}
        valueText="Reviewed"
        onRemove={() => {}}
      />,
      'light',
    );
    expect(
      screen.getByRole('button', { name: 'Remove filter Status: Reviewed' }),
    ).toBeInTheDocument();
  });
});
