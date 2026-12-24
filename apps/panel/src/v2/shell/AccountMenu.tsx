import {
  BookOpen,
  Briefcase,
  Building2,
  CreditCard,
  History,
  Keyboard,
  LogOut,
} from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '@/auth/auth-context';
import { cn } from '@/lib/utils';
import { legacyHref } from '@/root-choice';
import { useTheme } from '@/theme/theme-context';
import { THEME_PREFERENCES, type ThemePreference } from '@/theme/theme';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from './menu';
import { paths } from './nav';
import { useShell } from './shell-context';

const THEME_LABEL: Record<ThemePreference, string> = {
  light: 'Light',
  dark: 'Dark',
  system: 'System',
};

/** Two initials from the display name, else from the address. */
export function initialsOf(name: string | null | undefined, email: string | null | undefined) {
  const source = (name ?? '').trim();
  if (source !== '') {
    const parts = source.split(/\s+/);
    return (
      (parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')
    ).toUpperCase();
  }
  return (email ?? '?').slice(0, 2).toUpperCase();
}

/**
 * The account button at the bottom of the sidebar and its menu (guideline section 4): name and
 * email, theme, workspace, billing, companies (owner and admin), docs, shortcuts, the old
 * interface, sign out.
 */
export function AccountMenu({
  ws,
  workspaceName,
  project,
  rail,
  showCompanies = false,
}: {
  ws: string;
  workspaceName: string;
  /**
   * Settings › Companies (2026-11-09): the Owner manages it, an Admin reads it, nobody else needs
   * it. Decided by the Shell from the role it already reads (`canViewCompanies`).
   */
  showCompanies?: boolean;
  /**
   * The project Docs opens (its Integrations page): the open one, else the workspace's first.
   * Absent only in a workspace with no projects, where Docs is not offered.
   */
  project: string | undefined;
  rail: boolean;
}) {
  const { user, signOut } = useAuth();
  const { theme, setTheme } = useTheme();
  const { setShortcutsOpen } = useShell();
  const { pathname } = useLocation();
  const name = user?.displayName ?? user?.email ?? '';
  const initials = initialsOf(user?.displayName, user?.email);

  return (
    <Menu>
      {/*
       * Named by its content, not an aria-label: a label of "Account" over the visible name failed
       * WCAG 2.5.3 (label in name, axe `label-content-name-mismatch`). The name reads
       * "Account: <name>", and the visible name is part of it.
       */}
      <MenuTrigger
        className={cn(
          'rounded-control hover:bg-accent focus-visible:ring-ring/30 mt-2 flex items-center gap-2.5 p-2 text-left text-[13px] font-medium outline-none focus-visible:ring-[3px]',
          rail && 'justify-center px-0',
        )}
      >
        <span
          aria-hidden="true"
          className="bg-subtle text-foreground flex size-6 shrink-0 items-center justify-center rounded-full text-[11px]"
        >
          {initials}
        </span>
        <span className="sr-only">Account:</span>{' '}
        <span className={rail ? 'sr-only' : 'min-w-0 flex-1 truncate'}>{name}</span>
      </MenuTrigger>
      <MenuContent side="top" className="w-[240px]">
        <div className="px-2 pt-1.5 pb-2">
          <div className="truncate font-medium">{user?.displayName ?? name}</div>
          <div className="text-muted-foreground truncate text-[12px]">{user?.email}</div>
        </div>
        <MenuSeparator />
        <MenuLabel>Theme</MenuLabel>
        <MenuRadioGroup
          value={theme}
          onValueChange={(value) => setTheme(value as ThemePreference)}
          aria-label="Theme"
        >
          {THEME_PREFERENCES.map((preference) => (
            <MenuRadioItem key={preference} value={preference}>
              {THEME_LABEL[preference]}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem asChild>
          <Link to={paths.home(ws)}>
            <Building2 aria-hidden="true" />
            <span className="flex-1">Workspace</span>
            <span className="text-muted-foreground text-[12px]">{workspaceName}</span>
          </Link>
        </MenuItem>
        <MenuItem asChild>
          <Link to={paths.billing(ws)}>
            <CreditCard aria-hidden="true" />
            Billing
          </Link>
        </MenuItem>
        {showCompanies && (
          <MenuItem asChild>
            <Link to={paths.companies(ws)}>
              <Briefcase aria-hidden="true" />
              Companies
            </Link>
          </MenuItem>
        )}
        {project !== undefined && (
          <MenuItem asChild>
            <Link to={paths.integrations(ws, project)}>
              <BookOpen aria-hidden="true" />
              Docs
            </Link>
          </MenuItem>
        )}
        <MenuItem onSelect={() => setShortcutsOpen(true)}>
          <Keyboard aria-hidden="true" />
          <span className="flex-1">Shortcuts</span>
          <span className="text-muted-foreground text-[12px]">?</span>
        </MenuItem>
        {/*
         * The old UI, kept at `/legacy` for two weeks after the cutover (brief section 5, M7). A plain
         * anchor, not a router `Link`: the UI is chosen once per page load (`App.tsx`), so the switch
         * is a page load. It opens the old UI's page for the page you are on (`legacyHref`).
         */}
        <MenuItem asChild>
          <a href={legacyHref(pathname)}>
            <History aria-hidden="true" />
            Old interface
          </a>
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          onSelect={() => {
            void signOut();
          }}
        >
          <LogOut aria-hidden="true" />
          Sign out
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
