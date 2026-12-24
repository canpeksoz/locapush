import { useLocation } from 'react-router-dom';
import { useNewInterfaceOffered } from '@/interface-switch';
import { newInterfaceHref } from '@/root-choice';

/**
 * "New interface", in both old-UI headers while the old UI lives at `/legacy` (M7 cutover).
 *
 * A plain anchor, not a router `Link`, on purpose: the old router's basename is `/legacy`, so a
 * `Link` could never leave it, and the UI is chosen once per page load (`App.tsx`), so the switch
 * has to be a page load. The address is the same page outside `/legacy`; the redesign redirects
 * old paths to its own pages.
 */
export function NewInterfaceLink() {
  const offered = useNewInterfaceOffered();
  const { pathname, search } = useLocation();
  if (!offered) return null;
  return (
    <a
      href={newInterfaceHref(pathname, search)}
      className="text-muted-foreground hover:text-foreground text-xs no-underline hover:no-underline"
    >
      New interface
    </a>
  );
}
