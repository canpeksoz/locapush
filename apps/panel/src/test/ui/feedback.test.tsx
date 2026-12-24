import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button } from '@/ui/button';
import { CodeBlock } from '@/ui/code-block';
import { ToastProvider } from '@/ui/toast';
import { useToast, type ToastInput } from '@/ui/toast-context';
import { expectNoAxeViolations, renderInTheme, THEMES } from './helpers';

function ToastButton({ input }: { input: ToastInput }) {
  const { toast } = useToast();
  return <Button onClick={() => toast(input)}>Show</Button>;
}

const FILES = [
  { name: 'pubspec.yaml', code: 'dependencies:\n  locapush_flutter: ^1.4.0' },
  { name: 'main.dart', code: "await Locapush.init(project: 'vsr_8f2k1q');" },
];

afterEach(() => {
  vi.useRealTimers();
});

describe.each(THEMES)('Toast and CodeBlock (%s)', (theme) => {
  it('a toast renders in a live region with its action, no axe violations', async () => {
    const user = userEvent.setup();
    const { container } = renderInTheme(
      <ToastProvider>
        <ToastButton
          input={{
            title: '3 strings marked reviewed',
            action: { label: 'Undo', onClick: () => {} },
          }}
        />
      </ToastProvider>,
      theme,
    );
    await user.click(screen.getByRole('button', { name: 'Show' }));
    const toast = await screen.findByText('3 strings marked reviewed');
    expect(toast.closest('li')).toHaveAttribute('data-tone', 'success');
    expect(screen.getByRole('region', { name: /Notification/ })).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('a code block renders tabs and a copy button, no axe violations', async () => {
    const { container } = renderInTheme(<CodeBlock files={FILES} label="Setup files" />, theme);
    expect(screen.getByRole('tablist', { name: 'Setup files' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy pubspec.yaml' })).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});

describe('Toast behaviour', () => {
  it('runs the action (Undo) and can be dismissed by its close button', async () => {
    const user = userEvent.setup();
    const undo = vi.fn();
    renderInTheme(
      <ToastProvider>
        <ToastButton input={{ title: 'Saved', action: { label: 'Undo', onClick: undo } }} />
      </ToastProvider>,
      'light',
    );
    await user.click(screen.getByRole('button', { name: 'Show' }));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(undo).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Show' }));
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByText('Saved')).toBeNull());
  });

  it('an error toast uses the card surface and an assertive announcement', async () => {
    const user = userEvent.setup();
    renderInTheme(
      <ToastProvider>
        <ToastButton
          input={{
            tone: 'error',
            title: "Claude isn't connected",
            description: 'Plural strings stay in English.',
          }}
        />
      </ToastProvider>,
      'light',
    );
    await user.click(screen.getByRole('button', { name: 'Show' }));
    const toast = (await screen.findByText("Claude isn't connected")).closest('li');
    expect(toast).toHaveAttribute('data-tone', 'error');
    expect(toast).toHaveClass('bg-card');
    expect(screen.getByText('Plural strings stay in English.')).toBeInTheDocument();
  });

  it('closes by itself after its duration', async () => {
    const user = userEvent.setup();
    renderInTheme(
      <ToastProvider>
        <ToastButton input={{ title: 'Published v9', duration: 50 }} />
      </ToastProvider>,
      'light',
    );
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(await screen.findByText('Published v9')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Published v9')).toBeNull(), { timeout: 2000 });
  });

  it('refuses useToast() outside a provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderInTheme(<ToastButton input={{ title: 'x' }} />, 'light')).toThrow(
      /ToastProvider/,
    );
  });
});

describe('CodeBlock behaviour', () => {
  it('arrow keys switch files and Copy copies the file that is shown', async () => {
    const user = userEvent.setup();
    const copy = vi.fn(() => Promise.resolve());
    renderInTheme(<CodeBlock files={FILES} copy={copy} />, 'light');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('locapush_flutter');
    screen.getByRole('tab', { name: 'pubspec.yaml' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'main.dart' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Locapush.init');
    await user.click(screen.getByRole('button', { name: 'Copy main.dart' }));
    expect(copy).toHaveBeenCalledWith(FILES[1]!.code);
    expect(screen.getByRole('button', { name: 'Copy main.dart' })).toHaveTextContent('Copied');
    expect(screen.getByRole('status')).toHaveTextContent('main.dart copied');
  });

  it('says so when the clipboard refuses, then resets', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    renderInTheme(
      <CodeBlock files={[FILES[0]!]} copy={() => Promise.reject(new Error('denied'))} />,
      'light',
    );
    // One file: no tab list, just its name.
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByText('pubspec.yaml')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy pubspec.yaml' }));
    expect(screen.getByRole('button', { name: 'Copy pubspec.yaml' })).toHaveTextContent(
      'Copy failed',
    );
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(screen.getByRole('button', { name: 'Copy pubspec.yaml' })).toHaveTextContent(/^Copy$/);
  });
});
