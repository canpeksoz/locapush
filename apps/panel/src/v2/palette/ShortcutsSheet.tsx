import { Dialog, DialogContent, DialogDescription, DialogTitle, Kbd } from '@/ui';
import { SHORTCUT_GROUPS } from './shortcuts';
import { useReturnFocus } from './use-return-focus';

/** `?` (Shortcuts artboard, PDF p39-40): every shortcut, in the board's four groups. */
export function ShortcutsSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const onCloseAutoFocus = useReturnFocus(open);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus} showClose className="w-[640px] gap-5">
        <DialogTitle className="text-[16px] leading-6 font-semibold">
          Keyboard shortcuts
        </DialogTitle>
        <DialogDescription className="sr-only">
          Shortcuts that work anywhere, in the keys table, in focus mode and for publishing.
        </DialogDescription>
        <div className="grid grid-cols-1 gap-x-8 gap-y-6 sm:grid-cols-2">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h3 className="text-muted-foreground m-0 mb-1 text-[12px] font-medium">
                {group.title}
              </h3>
              <dl className="m-0">
                {group.items.map((item) => (
                  <div
                    key={item.label}
                    className="border-border flex items-center justify-between gap-3 border-b py-2 text-[13px] last:border-b-0"
                  >
                    <dt>{item.label}</dt>
                    <dd className="m-0">
                      <Kbd>{item.keys}</Kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
