import { screen } from '@testing-library/react';
import { KeyRound } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { Button } from '@/ui/button';
import { Dot, StatusBar } from '@/ui/dot';
import { EmptyState } from '@/ui/empty-state';
import { Pill, ReleasePill, StatusPill } from '@/ui/pill';
import { ProgressBar, ProgressRing } from '@/ui/progress';
import { SkeletonGroup, Skeleton, SkeletonTable } from '@/ui/skeleton';
import { STATUS_META, UI_STATUSES } from '@/ui/status';
import { UsageMeter } from '@/ui/usage-meter';
import { expectNoAxeViolations, renderInTheme, THEMES } from './helpers';

describe.each(THEMES)('display components (%s)', (theme) => {
  it('Pill, ReleasePill, StatusPill, Dot and StatusBar render accessibly', async () => {
    const { container } = renderInTheme(
      <div>
        {(['neutral', 'primary', 'success', 'warning', 'danger'] as const).map((tone) => (
          <Pill key={tone} tone={tone}>
            {tone}
          </Pill>
        ))}
        <Pill appearance="outline">Flutter</Pill>
        <Pill appearance="dashed">React Native · Coming soon</Pill>
        <ReleasePill state="live">Live v8</ReleasePill>
        <ReleasePill state="pending">12 changes pending</ReleasePill>
        <ReleasePill state="draft">Draft</ReleasePill>
        {UI_STATUSES.map((status) => (
          <StatusPill key={status} status={status} />
        ))}
        <Dot status="outdated" label="Source changed" />
        <Dot tone="success" />
        <div className="relative">
          <StatusBar status="machine" />
          Şimdi değil
        </div>
      </div>,
      theme,
    );
    expect(screen.getByText('Live v8').closest('[data-state]')).toHaveAttribute(
      'data-state',
      'live',
    );
    await expectNoAxeViolations(container);
  });

  it('ProgressBar, ProgressRing and UsageMeter expose progressbar semantics', async () => {
    const { container } = renderInTheme(
      <div>
        <ProgressBar value={98} label="Turkish" showLabel />
        <ProgressBar value={46} label="Arabic translated" tone="warning" />
        <ProgressRing value={72} label="72 percent translated" />
        <ProgressRing value={97} size={40} label="97 percent translated" />
        <UsageMeter label="Keys" value={544} limit={1000} />
      </div>,
      theme,
    );
    expect(screen.getByRole('progressbar', { name: 'Turkish' })).toHaveAttribute(
      'aria-valuenow',
      '98',
    );
    expect(screen.getByRole('progressbar', { name: '97 percent translated' })).toHaveTextContent(
      '97',
    );
    expect(screen.getByRole('progressbar', { name: 'Keys used' })).toHaveAttribute(
      'aria-valuenow',
      '54',
    );
    await expectNoAxeViolations(container);
  });

  it('Skeleton and EmptyState render accessibly, with no visible loading text', async () => {
    const { container } = renderInTheme(
      <div>
        <SkeletonTable label="Loading keys" rows={3} />
        <EmptyState
          icon={KeyRound}
          title="No strings yet"
          description="Bring your app's text in, or start by hand."
          actions={
            <>
              <Button variant="primary">Import file</Button>
              <Button>Add key</Button>
            </>
          }
        />
      </div>,
      theme,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'No strings yet' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading keys');
    await expectNoAxeViolations(container);
  });
});

describe('status vocabulary', () => {
  it('uses the redesign copy and an icon for every status (never colour alone)', () => {
    expect(UI_STATUSES).toHaveLength(6);
    expect(STATUS_META.machine.label).toBe('Auto translated');
    expect(STATUS_META.attention.label).toBe('Needs attention');
    expect(STATUS_META.outdated.label).toBe('Source changed');
    for (const status of UI_STATUSES) {
      expect(STATUS_META[status].icon).toBeTruthy();
      expect(STATUS_META[status].dot).toBe(`bg-status-${status}-dot`);
    }
  });

  it('a Dot is announced only when it carries the meaning alone', () => {
    renderInTheme(
      <div>
        <Dot status="attention" label="Needs you" />
        <Dot status="reviewed" data-testid="silent" />
      </div>,
      'light',
    );
    expect(screen.getByRole('img', { name: 'Needs you' })).toBeInTheDocument();
    expect(screen.getByTestId('silent')).toHaveAttribute('aria-hidden', 'true');
    // An unlabelled dot must not claim to be an image: that would be an image with no name.
    expect(screen.getByTestId('silent')).not.toHaveAttribute('role');
  });
});

describe('Progress behaviour', () => {
  it('clamps out-of-range and NaN values', () => {
    renderInTheme(
      <div>
        <ProgressBar value={140} label="over" />
        <ProgressBar value={-3} label="under" />
        <ProgressRing value={Number.NaN} label="nan" />
      </div>,
      'light',
    );
    expect(screen.getByRole('progressbar', { name: 'over' })).toHaveAttribute(
      'aria-valuenow',
      '100',
    );
    expect(screen.getByRole('progressbar', { name: 'under' })).toHaveAttribute(
      'aria-valuenow',
      '0',
    );
    expect(screen.getByRole('progressbar', { name: 'nan' })).toHaveAttribute('aria-valuenow', '0');
  });

  it('a 24px ring hides its number; a 40px ring shows it', () => {
    renderInTheme(
      <div>
        <ProgressRing value={72} label="small" />
        <ProgressRing value={72} size={40} label="large" />
      </div>,
      'light',
    );
    expect(screen.getByRole('progressbar', { name: 'small' })).not.toHaveTextContent('72');
    expect(screen.getByRole('progressbar', { name: 'large' })).toHaveTextContent('72');
  });
});

describe('UsageMeter behaviour', () => {
  const upgrade = <a href="/billing">Upgrade</a>;

  it('says "Not tracked yet" when the number is not measured, with no bar', () => {
    renderInTheme(
      <UsageMeter label="OTA requests" value={null} limit={10000} upgrade={upgrade} />,
      'light',
    );
    expect(screen.getByText('Not tracked yet')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Upgrade' })).toBeNull();
  });

  it('offers Upgrade from 80% on, not at 79%', () => {
    const { rerender } = renderInTheme(
      <UsageMeter label="Keys" value={799} limit={1000} upgrade={upgrade} />,
      'light',
    );
    expect(screen.queryByRole('link', { name: 'Upgrade' })).toBeNull();
    rerender(<UsageMeter label="Keys" value={800} limit={1000} upgrade={upgrade} />);
    // rerender replaces the UiRoot wrapper; the meter is what is under test here.
    expect(screen.getByRole('link', { name: 'Upgrade' })).toBeInTheDocument();
  });

  it('shows value / limit, formatted, and no bar for an unlimited plan', () => {
    renderInTheme(<UsageMeter label="Seats" value={12000} limit={null} />, 'light');
    expect(screen.getByText('12,000')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});

describe('Skeleton behaviour', () => {
  it('announces what is loading to screen readers only, and hides every bar', () => {
    const { container } = renderInTheme(
      <SkeletonGroup label="Loading projects">
        <Skeleton className="w-24" />
      </SkeletonGroup>,
      'light',
    );
    const region = screen.getByRole('status');
    expect(region).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Loading projects')).toHaveClass('sr-only');
    expect(container.textContent).not.toMatch(/Loading\.\.\./);
    for (const bar of container.querySelectorAll('[data-slot="skeleton"]')) {
      expect(bar).toHaveAttribute('aria-hidden', 'true');
    }
  });
});
