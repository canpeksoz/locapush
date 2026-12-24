import { useState } from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Input, Textarea } from '@/ui/input';
import { Search } from '@/ui/search';
import { expectNoAxeViolations, renderInTheme, THEMES } from './helpers';

function ControlledSearch({ onEscapeOutside }: { onEscapeOutside?: () => void }) {
  const [value, setValue] = useState('');
  return (
    <div
      onKeyDown={(event) => {
        if (event.key === 'Escape') onEscapeOutside?.();
      }}
    >
      <Search aria-label="Search keys" value={value} onValueChange={setValue} shortcut="/" />
      <output>{value}</output>
    </div>
  );
}

describe.each(THEMES)('Input, Textarea, Search (%s)', (theme) => {
  it('renders labelled fields with no axe violations', async () => {
    const { container } = renderInTheme(
      <div>
        <label>
          Project name
          <Input defaultValue="Cobalt" />
        </label>
        <label>
          Key
          <Input mono defaultValue="auth.sign_in" aria-invalid />
        </label>
        <label>
          Description
          <Textarea defaultValue="Shown on the sign in screen." />
        </label>
        <ControlledSearch />
      </div>,
      theme,
    );
    expect(screen.getByLabelText('Key')).toHaveClass('font-mono');
    expect(screen.getByLabelText('Key')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('searchbox', { name: 'Search keys' })).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});

describe('Input and Textarea behaviour', () => {
  it('take typed text and are reachable by Tab', async () => {
    const user = userEvent.setup();
    renderInTheme(
      <div>
        <Input aria-label="Name" />
        <Textarea aria-label="Notes" />
      </div>,
      'light',
    );
    await user.tab();
    expect(screen.getByLabelText('Name')).toHaveFocus();
    await user.keyboard('Cobalt');
    await user.tab();
    await user.keyboard('line one{Enter}line two');
    expect(screen.getByLabelText('Name')).toHaveValue('Cobalt');
    expect(screen.getByLabelText('Notes')).toHaveValue('line one\nline two');
  });
});

describe('Search behaviour', () => {
  it('shows the shortcut hint only while empty, and a clear button once there is text', async () => {
    const user = userEvent.setup();
    const { container } = renderInTheme(<ControlledSearch />, 'light');
    expect(container.querySelector('kbd')).toHaveTextContent('/');
    await user.type(screen.getByRole('searchbox'), 'auth');
    expect(container.querySelector('kbd')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });

  it('Escape clears a non-empty field and is swallowed; on an empty field it passes through', async () => {
    const user = userEvent.setup();
    const outside = vi.fn();
    renderInTheme(<ControlledSearch onEscapeOutside={outside} />, 'light');
    await user.type(screen.getByRole('searchbox'), 'paywall');
    await user.keyboard('{Escape}');
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(outside).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(outside).toHaveBeenCalledTimes(1);
  });
});
