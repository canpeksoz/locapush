import { PUBLIC_SITE } from '@locapush/shared';
import { UserX } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/auth/auth-context';
import { Button, EmptyState } from '@/ui';

/** Early access is invite-only; this is the way in for someone without an invite. */
export const REQUEST_ACCESS_URL = `mailto:${PUBLIC_SITE.supportEmail}?subject=Locapush%20early%20access`;

/**
 * A whole page, with no sidebar, for a signed-in person who cannot use the workspace in the
 * address (ruling 2026-11-11), or, with no `ws`, who belongs to no workspace at all. The
 * rules answer "not invited" and "no such workspace" the same way, so the page does not pretend
 * to tell them apart.
 *
 * The shell used to keep its sidebar around this, with the default workspace's name, Team and
 * Billing in it, which read as "you are in Operator but may not use it" (production, 2026-12-15).
 */
export function NotAMember({ ws }: { ws?: string }) {
  const { user, signOut } = useAuth();
  const email = user?.email ?? 'this account';
  return (
    <div className="bg-card text-foreground flex min-h-dvh items-center justify-center p-6">
      <EmptyState
        icon={UserX}
        title={ws === undefined ? "You're not in a workspace yet" : "You can't open this workspace"}
        description={
          ws === undefined
            ? `You're signed in as ${email}. Locapush workspaces are invite-only: ask the person who runs your team's workspace to invite this address. Signed in with the wrong account? Sign out and pick another.`
            : `You're signed in as ${email}, which isn't a member here. Ask a workspace owner to invite this address, then reload the page.`
        }
        actions={
          <>
            {ws === undefined ? (
              <Button asChild>
                <a href={REQUEST_ACCESS_URL}>Request early access</a>
              </Button>
            ) : (
              <Button asChild>
                <Link to="/">Go to your workspace</Link>
              </Button>
            )}
            <Button
              onClick={() => {
                void signOut();
              }}
            >
              Sign out
            </Button>
          </>
        }
      />
    </div>
  );
}
