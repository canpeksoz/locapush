import { createContext, useContext } from 'react';

/**
 * The element overlays portal into. Radix portals into `document.body` by
 * default, which is OUTSIDE the v2 root, so a dialog would render with the old
 * UI's tokens. Every v2 overlay asks for this container instead.
 */
export const PortalContainerContext = createContext<HTMLElement | null>(null);

/** The nearest `UiRoot` element, for a Radix `Portal`'s `container` prop. */
export function usePortalContainer(): HTMLElement | undefined {
  return useContext(PortalContainerContext) ?? undefined;
}
