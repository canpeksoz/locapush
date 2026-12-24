import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Ellipsis, Plus } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from '@/ui/button';
import { Kbd } from '@/ui/kbd';
import { expectNoAxeViolations, renderInTheme, THEMES } from './helpers';

describe.each(THEMES)('Button and Kbd (%s)', (theme) => {
  it('renders every variant and size, accessible, with the kbd hint inside', async () => {
    const { container } = renderInTheme(
      <div>
        <Button variant="primary" kbd="N">
          <Plus aria-hidden="true" />
          New key
        </Button>
        <Button>Secondary</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="destructive">Delete project</Button>
        <Button variant="link">Use sample project</Button>
        <Button size="sm">Small</Button>
        <Button size="lg">Large</Button>
        <Button icon aria-label="More actions">
          <Ellipsis aria-hidden="true" />
        </Button>
        <Button variant="primary" disabled>
          Publish
        </Button>
        <p>
          Press <Kbd>⌘ K</Kbd> to search
        </p>
      </div>,
      theme,
    );
    const newKey = screen.getByRole('button', { name: 'New key' });
    // The hint is visible but not part of the name: "New key", not "New key N".
    expect(newKey.querySelector('kbd')).toHaveTextContent('N');
    expect(newKey.querySelector('kbd')).toHaveAttribute('aria-hidden', 'true');
    expect(newKey).toHaveAttribute('data-variant', 'primary');
    expect(screen.getByRole('button', { name: 'More actions' })).toHaveClass('w-8');
    expect(screen.getByRole('button', { name: 'Large' })).toHaveClass('h-10');
    expect(screen.getByRole('button', { name: 'Small' })).toHaveClass('h-7');
    await expectNoAxeViolations(container);
  });
});

describe('Button behaviour', () => {
  it('defaults to type="button" so it never submits a form by accident', () => {
    const onSubmit = vi.fn((event: Event) => event.preventDefault());
    renderInTheme(
      <form onSubmit={(event) => onSubmit(event.nativeEvent)}>
        <Button>Cancel</Button>
      </form>,
      'light',
    );
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveAttribute('type', 'button');
    screen.getByRole('button', { name: 'Cancel' }).click();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('is keyboard operable: Tab reaches it, Enter and Space activate it', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    renderInTheme(<Button onClick={onClick}>Publish</Button>, 'light');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Publish' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('a disabled button is skipped by Tab and ignores clicks', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    renderInTheme(
      <div>
        <Button disabled onClick={onClick}>
          Publish
        </Button>
        <Button>Next</Button>
      </div>,
      'light',
    );
    await user.tab();
    expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('asChild renders the child element with button styling', () => {
    renderInTheme(
      <Button asChild variant="primary">
        <a href="/keys">Open keys</a>
      </Button>,
      'light',
    );
    const link = screen.getByRole('link', { name: 'Open keys' });
    expect(link).toHaveAttribute('data-slot', 'button');
    expect(link).toHaveClass('bg-primary');
  });
});
