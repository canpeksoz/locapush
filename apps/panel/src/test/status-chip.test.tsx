import { render, screen } from '@testing-library/react';
import { TRANSLATION_STATUSES } from '@locapush/shared';
import { describe, expect, it } from 'vitest';
import { Pill } from '@/components/ui/pill';
import { StatusChip } from '@/components/ui/status-chip';

describe('status chip', () => {
  it('renders a chip for every status the product has', () => {
    // Liveness control: the list comes from @locapush/shared, so a status added
    // there without a colour here fails this test instead of rendering blank.
    expect(TRANSLATION_STATUSES.length).toBe(5);
    for (const status of TRANSLATION_STATUSES) {
      const { container, unmount } = render(<StatusChip status={status} />);
      const chip = container.firstElementChild;
      expect(chip).toHaveTextContent(status);
      expect(chip?.className).toContain(`bg-status-${status}`);
      // A chip inside an RTL cell must not be reordered by its surroundings.
      expect(chip).toHaveAttribute('dir', 'ltr');
      unmount();
    }
  });
});

describe('pill', () => {
  it('shows a dot only when asked, since only the unpublished pill has one', () => {
    const { container: withDot } = render(
      <Pill tone="warning" dot>
        23 unpublished changes
      </Pill>,
    );
    expect(withDot.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);
    expect(screen.getByText('23 unpublished changes')).toBeInTheDocument();

    const { container: withoutDot } = render(<Pill>Up to date</Pill>);
    expect(withoutDot.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0);
  });
});
