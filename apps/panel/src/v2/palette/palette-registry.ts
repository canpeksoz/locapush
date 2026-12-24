/**
 * Pluggable result sources for the command palette (Palette artboard, PDF p37-38).
 *
 * The palette owns Pages, Projects and Actions. Anything else -- key search first (lane B, brief
 * M3 item 8) -- registers a source here, and its results appear under the source's group. A
 * source answers a query synchronously or with a promise; a source that throws or rejects simply
 * contributes nothing.
 *
 * Two ways in:
 *   - `usePaletteSource(source)` inside a component: registered while it is mounted.
 *   - `registerPaletteSource(source)` from anywhere: returns the unregister function.
 */

import { useEffect, useSyncExternalStore } from 'react';

export interface PaletteContext {
  navigate: (to: string) => void;
  close: () => void;
}

export interface PaletteItem {
  /** Unique within its source. */
  id: string;
  /** The main text, e.g. `cta.start_trial` or "Releases". */
  label: string;
  /** Dimmed text before the label, e.g. the key namespace `paywall.`. */
  prefix?: string | undefined;
  /** Right-aligned secondary text, e.g. the source string or the project name. */
  meta?: string | undefined;
  /** Render label and prefix in the mono face (keys). */
  mono?: boolean | undefined;
  /** A shortcut hint shown on the right, e.g. `N`. */
  kbd?: string | undefined;
  /** Extra words that should match, e.g. "pay plan invoice" for Billing. */
  keywords?: string | undefined;
  /** Enter. */
  perform: (context: PaletteContext) => void;
  /** ⌘Enter, e.g. open a key in focus mode. Falls back to `perform`. */
  performAlt?: ((context: PaletteContext) => void) | undefined;
}

export interface PaletteSource {
  /** Unique; registering the same id again replaces the earlier source. */
  id: string;
  /** The group heading, e.g. "Keys". The palette lists Keys first, as the board does. */
  group: string;
  /** Called with the trimmed query; an empty query is not sent. */
  search: (query: string) => readonly PaletteItem[] | Promise<readonly PaletteItem[]>;
}

let sources: readonly PaletteSource[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function registerPaletteSource(source: PaletteSource): () => void {
  sources = [...sources.filter((existing) => existing.id !== source.id), source];
  emit();
  return () => {
    const before = sources.length;
    sources = sources.filter((existing) => existing !== source);
    if (sources.length !== before) emit();
  };
}

/** Register `source` while the calling component is mounted. Pass a stable (memoised) source. */
export function usePaletteSource(source: PaletteSource | null): void {
  useEffect(() => (source === null ? undefined : registerPaletteSource(source)), [source]);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The registered sources, for the palette. */
export function usePaletteSources(): readonly PaletteSource[] {
  return useSyncExternalStore(
    subscribe,
    () => sources,
    () => sources,
  );
}

/** Case-insensitive substring match over prefix, label, meta and keywords. */
export function matches(item: PaletteItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === '') return true;
  const haystack =
    `${item.prefix ?? ''}${item.label} ${item.meta ?? ''} ${item.keywords ?? ''}`.toLowerCase();
  return haystack.includes(needle);
}
