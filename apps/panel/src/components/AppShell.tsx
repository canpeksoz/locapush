import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/auth/auth-context';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  dropdownMenuItemClass,
} from '@/components/ui/dropdown-menu';
import { NewInterfaceLink } from '@/components/NewInterfaceLink';
import { userInitials } from '@/project/project-identity';

/**
 * The global 46px bar from `1a`: the product mark, a `docs` affordance, and the avatar that holds
 * the way out.
 *
 * The in-project screens do NOT sit inside this shell — they have their own header (the project
 * switcher and the four tabs), which is why the two levels are separate components rather than one
 * header with conditional halves.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { user, signOut } = useAuth();
  const initials = userInitials(user?.displayName ?? null, user?.email ?? null);

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="bg-card border-border-rule flex h-[46px] shrink-0 items-center gap-2.5 border-b px-5">
        <Link to="/projects" className="flex items-center gap-2.5 no-underline hover:no-underline">
          <img
            src="/locapush-icon.png"
            alt=""
            aria-hidden="true"
            className="size-[22px] shrink-0 rounded-[22%]"
          />
          <span className="text-foreground text-[13px] font-semibold">Locapush</span>
        </Link>
        <div className="flex-1" />
        <NewInterfaceLink />
        {/*
          The design puts a `docs` link here, and there is nowhere for it to go yet: the SDK and
          its documentation are M4. Rendered as the affordance it will be, explaining itself on
          hover, in the same way M0 rendered the "New project" button before this milestone built
          it. Give it a destination the day one exists.
        */}
        <span
          className="text-muted-foreground cursor-not-allowed text-xs"
          title="Documentation arrives with the SDK in M4."
        >
          docs
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Account"
            className="bg-primary-tint text-primary flex size-[26px] items-center justify-center rounded-full text-[11px] font-semibold"
          >
            {initials}
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <div className="text-muted-foreground px-2.5 py-1.5 text-[11.5px]">
              {user?.email ?? ''}
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className={dropdownMenuItemClass}
              onSelect={() => {
                void signOut();
              }}
            >
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <main className="flex-1">{children}</main>
    </div>
  );
}
