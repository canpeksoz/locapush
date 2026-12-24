import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Button } from '@/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/ui/dialog';
import { Input } from '@/ui/input';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/ui/tabs';
import { expectNoAxeViolations, renderInTheme, THEMES } from './helpers';

function RollbackDialog() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button>Roll back</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Roll back to v6?</DialogTitle>
          <DialogDescription>
            We copy v6 forward as v9. v7 and v8 stay in history.
          </DialogDescription>
        </DialogHeader>
        <label>
          Note (optional)
          <Input />
        </label>
        <DialogFooter>
          <DialogClose asChild>
            <Button>Cancel</Button>
          </DialogClose>
          <Button variant="primary">Roll back to v6</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function KeySheet() {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button>Open key</Button>
      </SheetTrigger>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>credits.remaining</SheetTitle>
          <SheetDescription>Key details</SheetDescription>
        </SheetHeader>
        <Tabs defaultValue="details">
          <TabsList aria-label="Key sections">
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>
          <SheetBody>
            <TabsContent value="details">Description and tags</TabsContent>
            <TabsContent value="history">Edited 2 days ago by Cem</TabsContent>
          </SheetBody>
        </Tabs>
        <SheetFooter>
          <Button>Mark reviewed</Button>
          <Button variant="primary">Save</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

describe.each(THEMES)('Dialog and Sheet (%s)', (theme) => {
  it('Dialog: named, modal, inside the v2 root, no axe violations while open', async () => {
    const user = userEvent.setup();
    const { container } = renderInTheme(<RollbackDialog />, theme);
    await user.click(screen.getByRole('button', { name: 'Roll back' }));
    const dialog = screen.getByRole('dialog', { name: 'Roll back to v6?' });
    expect(dialog).toHaveAccessibleDescription(/copy v6 forward/);
    expect(dialog.closest('[data-ui="v2"]')).toHaveAttribute('data-theme', theme);
    await expectNoAxeViolations(container);
  });

  it('Sheet: named, inside the v2 root, no axe violations while open', async () => {
    const user = userEvent.setup();
    const { container } = renderInTheme(<KeySheet />, theme);
    await user.click(screen.getByRole('button', { name: 'Open key' }));
    const sheet = screen.getByRole('dialog', { name: 'credits.remaining' });
    expect(sheet.closest('[data-ui="v2"]')).toHaveAttribute('data-theme', theme);
    expect(sheet.style.width).toBe('440px');
    await expectNoAxeViolations(container);
  });
});

describe('Dialog behaviour', () => {
  it('opens from the keyboard and moves focus inside', async () => {
    const user = userEvent.setup();
    renderInTheme(<RollbackDialog />, 'light');
    await user.tab();
    await user.keyboard('{Enter}');
    const dialog = screen.getByRole('dialog');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  });

  it('traps focus: Tab and Shift+Tab cycle inside the dialog', async () => {
    const user = userEvent.setup();
    renderInTheme(
      <div>
        <RollbackDialog />
        <button type="button">Outside</button>
      </div>,
      'light',
    );
    await user.click(screen.getByRole('button', { name: 'Roll back' }));
    const dialog = screen.getByRole('dialog');
    for (let i = 0; i < 6; i += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    for (let i = 0; i < 6; i += 1) {
      await user.tab({ shift: true });
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    expect(screen.queryByRole('button', { name: 'Outside' })).toBeNull(); // hidden from AT while modal
  });

  it('Escape closes and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    renderInTheme(<RollbackDialog />, 'light');
    const trigger = screen.getByRole('button', { name: 'Roll back' });
    await user.click(trigger);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it('Cancel closes and returns focus too', async () => {
    const user = userEvent.setup();
    renderInTheme(<RollbackDialog />, 'light');
    const trigger = screen.getByRole('button', { name: 'Roll back' });
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger).toHaveFocus();
  });
});

describe('Sheet behaviour', () => {
  it('traps focus, Escape closes and returns focus', async () => {
    const user = userEvent.setup();
    renderInTheme(<KeySheet />, 'light');
    const trigger = screen.getByRole('button', { name: 'Open key' });
    await user.click(trigger);
    const sheet = screen.getByRole('dialog');
    for (let i = 0; i < 6; i += 1) {
      await user.tab();
      expect(sheet).toContainElement(document.activeElement as HTMLElement);
    }
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it('the close button is named and closes the sheet', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    renderInTheme(
      <Sheet defaultOpen onOpenChange={onOpenChange}>
        <SheetContent>
          <SheetTitle>Key</SheetTitle>
          <SheetDescription>Details</SheetDescription>
        </SheetContent>
      </Sheet>,
      'light',
    );
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('tabs inside switch with the arrow keys', async () => {
    const user = userEvent.setup();
    renderInTheme(<KeySheet />, 'light');
    await user.click(screen.getByRole('button', { name: 'Open key' }));
    screen.getByRole('tab', { name: 'Details' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'History' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Edited 2 days ago by Cem');
  });
});
