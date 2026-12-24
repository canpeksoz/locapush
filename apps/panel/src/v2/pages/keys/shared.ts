import { useCallback, useContext, useEffect, useState } from 'react';
import { resolveLocale } from '@locapush/shared';
import { STATUS_META } from '@/ui/status';
import { ToastContext, type ToastInput } from '@/ui/toast-context';

/** v2's name for an engine's write, in sentences too ("Auto translated into Turkish"). */
export const AUTO_TRANSLATED = STATUS_META.machine.label;

/**
 * Show a toast when the shell mounted a `ToastProvider`, and do nothing when it did not: a missing
 * provider must not take the Keys page down (lane A owns where the provider lives).
 */
export function useNotify(): (input: ToastInput) => void {
  const api = useContext(ToastContext);
  return useCallback(
    (input: ToastInput) => {
      api?.toast(input);
    },
    [api],
  );
}

/** Below this width the Keys page switches to the card list (brief: shell drawer under 1024px). */
export const NARROW_QUERY = '(max-width: 1023px)';

function matches(query: string): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false;
  } catch {
    return false;
  }
}

/** True while the viewport matches `query`; false where `matchMedia` does not exist. */
export function useMediaQuery(query: string): boolean {
  const [value, setValue] = useState(() => matches(query));
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const list = window.matchMedia(query);
    const onChange = () => {
      setValue(list.matches);
    };
    onChange();
    list.addEventListener('change', onChange);
    return () => {
      list.removeEventListener('change', onChange);
    };
  }, [query]);
  return value;
}

export function languageName(locale: string): string {
  return resolveLocale(locale)?.englishName ?? locale;
}

/** Elements that own a keystroke, so a bare-letter shortcut must keep its hands off it. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable
  );
}

export function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

/**
 * Item 7 (phone): under 1024px a centred `DialogContent` is docked to the bottom edge instead, full
 * width, rounded on top only, clear of the home indicator. Same content and the same Radix dialog
 * (focus trap, Escape, return focus); only the container's geometry changes.
 */
export const BOTTOM_SHEET =
  'top-auto bottom-0 left-0 w-full max-w-full translate-x-0 translate-y-0 max-h-[92dvh] rounded-b-none border-x-0 border-b-0 pb-[env(safe-area-inset-bottom)] data-[state=open]:zoom-in-100 data-[state=open]:slide-in-from-bottom';

/** Item 7 (phone): a `DialogContent` that fills the screen (New key), clear of notch and home bar. */
export const FULL_SCREEN =
  'top-0 left-0 h-dvh max-h-dvh w-full max-w-full translate-x-0 translate-y-0 rounded-none border-0 pt-[calc(1.5rem+env(safe-area-inset-top))] pb-[calc(1.5rem+env(safe-area-inset-bottom))] data-[state=open]:zoom-in-100 data-[state=open]:slide-in-from-bottom';

/** The table footer's count: "1 key", "544 keys", "12 of 544 keys" (the noun follows the total). */
export function keyCountLabel(shown: number, total: number): string {
  const noun = total === 1 ? 'key' : 'keys';
  const all = total.toLocaleString('en-US');
  return shown === total ? `${all} ${noun}` : `${shown.toLocaleString('en-US')} of ${all} ${noun}`;
}
