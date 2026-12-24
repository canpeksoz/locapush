import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * Focus return for an overlay opened by a SHORTCUT rather than a trigger button. Radix returns
 * focus to its `Trigger`; with no trigger it would drop focus on `<body>`. This remembers what had
 * focus when `open` turned true and hands back an `onCloseAutoFocus` that restores it.
 */
export function useReturnFocus(open: boolean): (event: Event) => void {
  const returnTo = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open && document.activeElement instanceof HTMLElement) {
      returnTo.current = document.activeElement;
    }
  }, [open]);
  return useCallback((event: Event) => {
    const target = returnTo.current;
    returnTo.current = null;
    if (target !== null && target.isConnected && target !== document.body) {
      event.preventDefault();
      target.focus();
    }
  }, []);
}
