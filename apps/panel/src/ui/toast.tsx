import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import { Toast as ToastPrimitive } from 'radix-ui';
import { cn } from '@/lib/utils';
import { ToastContext, type ToastApi, type ToastInput } from './toast-context';

const EXIT_MS = 200;

interface ToastItem extends ToastInput {
  id: string;
  open: boolean;
}

/**
 * Guideline row "Toasts": bottom right, success / error, undo where possible.
 * Success and info use the inverse surface (dark on light, light on dark), as
 * in the Main artboard; errors use the card surface with a red icon. Radix
 * supplies the live region (`F8` jumps to it), swipe, Escape to dismiss and
 * pausing while hovered or focused.
 *
 * Mount once inside the `UiRoot`, then `const { toast } = useToast()`.
 */
export function ToastProvider({
  children,
  label = 'Notifications',
}: {
  children: ReactNode;
  /** Name of the toast region (a landmark). Must be unique if a page has two providers. */
  label?: string;
}) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const counter = useRef(0);
  // Exit timers still pending. Cleared on unmount, so none fires after the provider is gone (a
  // test environment torn down under a pending timer threw `window is not defined` on CI).
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const dismiss = useCallback((id: string) => {
    setItems((current) =>
      current.map((item) => (item.id === id ? { ...item, open: false } : item)),
    );
    // Keep the closed item long enough for its exit animation, then drop it.
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setItems((current) => current.filter((item) => item.id !== id));
    }, EXIT_MS);
    timers.current.add(timer);
  }, []);

  const toast = useCallback((input: ToastInput) => {
    counter.current += 1;
    const id = `toast-${counter.current}`;
    setItems((current) => [...current, { ...input, id, open: true }]);
    return id;
  }, []);

  const api = useMemo<ToastApi>(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext value={api}>
      <ToastPrimitive.Provider swipeDirection="right" label={label}>
        {children}
        {items.map((item) => (
          <ToastView
            key={item.id}
            item={item}
            onOpenChange={(open) => {
              if (!open) dismiss(item.id);
            }}
          />
        ))}
        <ToastPrimitive.Viewport
          label={`${label} ({hotkey})`}
          className="fixed right-4 bottom-4 z-[60] flex w-[380px] max-w-[calc(100vw-2rem)] flex-col gap-2 outline-none"
        />
      </ToastPrimitive.Provider>
    </ToastContext>
  );
}

function ToastView({
  item,
  onOpenChange,
}: {
  item: ToastItem;
  onOpenChange: (open: boolean) => void;
}) {
  const tone = item.tone ?? 'success';
  const inverse = tone !== 'error';
  const Icon = tone === 'success' ? CircleCheck : tone === 'error' ? TriangleAlert : Info;
  return (
    <ToastPrimitive.Root
      open={item.open}
      onOpenChange={onOpenChange}
      duration={item.duration ?? (tone === 'error' ? 8000 : 5000)}
      type={tone === 'error' ? 'foreground' : 'background'}
      data-tone={tone}
      className={cn(
        'rounded-card flex items-start gap-2.5 px-3 py-2.5 text-[13px] leading-5',
        inverse
          ? 'bg-inverse text-inverse-foreground shadow-toast'
          : 'border-border bg-card text-card-foreground shadow-menu border',
        'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 duration-150',
      )}
    >
      <Icon
        aria-hidden="true"
        strokeWidth={1.5}
        className={cn(
          'mt-0.5 size-4 shrink-0',
          tone === 'success' && 'text-inverse-success',
          tone === 'error' && 'text-destructive',
          tone === 'info' && 'text-inverse-muted',
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <ToastPrimitive.Title>{item.title}</ToastPrimitive.Title>
        {item.description != null && (
          <ToastPrimitive.Description
            className={inverse ? 'text-inverse-muted' : 'text-muted-foreground'}
          >
            {item.description}
          </ToastPrimitive.Description>
        )}
      </div>
      {item.action && (
        <ToastPrimitive.Action
          altText={item.action.altText ?? item.action.label}
          onClick={item.action.onClick}
          className={cn(
            'shrink-0 rounded-[4px] font-medium outline-none focus-visible:ring-2',
            inverse
              ? 'text-inverse-link focus-visible:ring-inverse-link'
              : 'text-primary-ink focus-visible:ring-ring/40',
          )}
        >
          {item.action.label}
        </ToastPrimitive.Action>
      )}
      <ToastPrimitive.Close
        aria-label="Dismiss"
        className={cn(
          'inline-flex size-5 shrink-0 items-center justify-center rounded-[4px] outline-none focus-visible:ring-2',
          inverse
            ? 'text-inverse-muted hover:text-inverse-foreground'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <X aria-hidden="true" className="size-3.5" />
      </ToastPrimitive.Close>
    </ToastPrimitive.Root>
  );
}
