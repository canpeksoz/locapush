import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import DevUiScreen, { DEV_UI_SENTINEL } from '@/dev/DevUiScreen';
import { THEME_STORAGE_KEY } from '@/theme/theme';
import { expectNoAxeViolations } from './helpers';

afterEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

/** Every section the Main artboard has, plus the usage meter and overlays the brief lists. */
const SECTIONS = [
  'Color tokens',
  'Translation status',
  'Type scale',
  'Buttons',
  'Inputs and combobox',
  'Pills and release status',
  'Segmented and filter bar',
  'Progress and usage',
  'Overlays',
  'Empty state',
  'Skeleton',
  'Code block (dark in both themes)',
];

describe('/dev/ui gallery', () => {
  it('renders every section in a light and a dark v2 root side by side', () => {
    const { container } = render(<DevUiScreen />);
    expect(container.querySelector(`[data-dev-gallery="${DEV_UI_SENTINEL}"]`)).not.toBeNull();
    const roots = [...container.querySelectorAll('main > [data-ui="v2"]')];
    expect(roots.map((root) => root.getAttribute('data-theme'))).toEqual(['light', 'dark']);
    for (const root of roots) {
      const headings = within(root as HTMLElement)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent);
      expect(headings).toEqual(SECTIONS);
    }
  });

  it('passes axe as a whole page', async () => {
    const { container } = render(<DevUiScreen />);
    await expectNoAxeViolations(container);
  });

  it('the theme switch persists the preference and repaints <html>', async () => {
    const user = userEvent.setup();
    render(<DevUiScreen />);
    const group = screen.getByRole('radiogroup', { name: 'Theme' });
    await user.click(within(group).getByRole('radio', { name: 'Dark' }));
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('opens the dialog from the gallery, inside the dark root, and passes axe open', async () => {
    const user = userEvent.setup();
    const { container } = render(<DevUiScreen />);
    const dark = container.querySelector('main > [data-ui="v2"][data-theme="dark"]') as HTMLElement;
    await user.click(within(dark).getByRole('button', { name: 'Open dialog' }));
    const dialog = screen.getByRole('dialog', { name: 'Roll back to v6?' });
    expect(dark).toContainElement(dialog);
    await expectNoAxeViolations(container);
  });
});
