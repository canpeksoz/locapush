/**
 * Shell-wide UI state: the sidebar rail, the mobile drawer, the command palette, the shortcuts
 * sheet, and the running-translation badge on the sidebar's Keys item.
 *
 * The rail preference survives a reload in `localStorage.tms_sidebar` (`'rail'` or absent); like
 * every storage access in this app it is wrapped, and a failure only loses persistence.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export const SIDEBAR_STORAGE_KEY = 'tms_sidebar';

function readRail(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'rail';
  } catch {
    return false;
  }
}

function writeRail(rail: boolean): void {
  try {
    if (rail) window.localStorage.setItem(SIDEBAR_STORAGE_KEY, 'rail');
    else window.localStorage.removeItem(SIDEBAR_STORAGE_KEY);
  } catch {
    // Storage unavailable: the choice holds for this session only.
  }
}

export interface ShellValue {
  /** The desktop sidebar is the 56px icon rail. */
  rail: boolean;
  toggleRail: () => void;
  /** The mobile drawer (under 1024px) is open. */
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
  /** Running-translation count on the Keys item; `undefined` or 0 shows no badge. */
  keysBadge: number | undefined;
  setKeysBadge: (count: number | undefined) => void;
}

const ShellContext = createContext<ShellValue | null>(null);

export function ShellProvider({ children }: { children: ReactNode }) {
  const [rail, setRail] = useState(readRail);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [keysBadge, setKeysBadge] = useState<number | undefined>(undefined);

  const toggleRail = useCallback(() => {
    setRail((current) => {
      writeRail(!current);
      return !current;
    });
  }, []);

  const value = useMemo<ShellValue>(
    () => ({
      rail,
      toggleRail,
      drawerOpen,
      setDrawerOpen,
      paletteOpen,
      setPaletteOpen,
      shortcutsOpen,
      setShortcutsOpen,
      keysBadge,
      setKeysBadge,
    }),
    [rail, toggleRail, drawerOpen, paletteOpen, shortcutsOpen, keysBadge],
  );
  return <ShellContext value={value}>{children}</ShellContext>;
}

export function useShell(): ShellValue {
  const value = useContext(ShellContext);
  if (value === null) throw new Error('useShell() must be used inside <ShellProvider>.');
  return value;
}

/**
 * Show `count` as the running-translation badge on the sidebar's Keys item while the caller is
 * mounted (the M4 UI wires its run subscription here). `undefined` or 0 clears it. A no-op
 * outside the shell.
 */
export function useKeysBadge(count: number | undefined): void {
  const setKeysBadge = useContext(ShellContext)?.setKeysBadge;
  useEffect(() => {
    if (setKeysBadge === undefined) return;
    setKeysBadge(count);
    return () => setKeysBadge(undefined);
  }, [setKeysBadge, count]);
}
