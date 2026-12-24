/**
 * How a page puts its title and its actions into the shell's topbar (lanes contract, "Shell
 * contract"): `useTopbar({ title, actions })`.
 *
 * AN EXTERNAL STORE, NOT CONTEXT STATE. `actions` is a React node, a new object on every render of
 * the page. Held in a provider's `useState`, each write would re-render the shell, the shell would
 * re-render the page through `<Outlet>`, and the page would write again: a render loop. Here the
 * page writes into a store that only the topbar subscribes to, so a write re-renders the topbar
 * and nothing above the page.
 */

import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

export interface TopbarOptions {
  /** The page title, e.g. "Keys". A node so a page can add a count ("Keys 544"). */
  title: ReactNode;
  /** Page actions, rendered left of the release state and the Publish button. */
  actions?: ReactNode;
}

export interface TopbarStore {
  get: () => TopbarOptions | null;
  set: (options: TopbarOptions | null) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createTopbarStore(): TopbarStore {
  let current: TopbarOptions | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (options) => {
      current = options;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const TopbarStoreContext = createContext<TopbarStore | null>(null);

export function TopbarProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createTopbarStore);
  return <TopbarStoreContext value={store}>{children}</TopbarStoreContext>;
}

/**
 * Set the topbar's title and actions for as long as the calling page is mounted.
 *
 * Outside a shell (a page rendered alone in a test) it is a no-op, so page lanes can test their
 * page without mounting the shell.
 */
export function useTopbar(options: TopbarOptions): void {
  const store = useContext(TopbarStoreContext);
  // No dependency list: the node changes every render and the store write is cheap.
  useLayoutEffect(() => {
    store?.set(options);
  });
  useLayoutEffect(() => {
    if (store === null) return;
    return () => store.set(null);
  }, [store]);
}

/** What the topbar renders: the page's options, or `null` when the page set none. */
export function useTopbarOptions(): TopbarOptions | null {
  const store = useContext(TopbarStoreContext);
  return useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    store?.get ?? nullSnapshot,
    store?.get ?? nullSnapshot,
  );
}

const noopSubscribe = () => () => {};
const nullSnapshot = () => null;
