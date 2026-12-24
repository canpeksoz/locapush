import { useEffect, useState } from 'react';
import { MailCheck, MailX } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/auth/auth-context';
import { Button, EmptyState, Skeleton, SkeletonGroup } from '@/ui';
import { acceptInvitesOnce } from '../shell/accept-invites';
import { BrandPanel, SignInForm } from './SignIn';

type Outcome =
  { kind: 'pending' } | { kind: 'accepted'; count: number } | { kind: 'none' } | { kind: 'failed' };

/**
 * Signed in: accept, and say what happened. The token in the URL is a link handle, not a
 * credential -- the server accepts by the VERIFIED EMAIL of the signed-in account -- so the page
 * never sends it anywhere.
 */
function Accepting({ uid, email }: { uid: string; email: string | null }) {
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'pending' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    acceptInvitesOnce(uid).then(
      (count) => {
        if (live) setOutcome(count > 0 ? { kind: 'accepted', count } : { kind: 'none' });
      },
      () => {
        if (live) setOutcome({ kind: 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, [uid, attempt]);

  if (outcome.kind === 'pending') {
    return (
      <SkeletonGroup
        label="Accepting your invite"
        className="flex w-full max-w-[360px] flex-col gap-3"
      >
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-4 w-full" />
      </SkeletonGroup>
    );
  }
  if (outcome.kind === 'accepted') {
    return (
      <EmptyState
        icon={MailCheck}
        headingLevel={2}
        title="You're in"
        description="Your invite is accepted. Your projects are waiting."
        actions={
          <Button asChild variant="primary">
            <Link to="/">Open workspace</Link>
          </Button>
        }
      />
    );
  }
  if (outcome.kind === 'none') {
    return (
      <EmptyState
        icon={MailX}
        headingLevel={2}
        title="No invite for this account"
        description={`There's no open invite for ${email ?? 'this account'}. Ask whoever invited you to send it to this address.`}
        actions={
          <Button asChild>
            <Link to="/">Go to Locapush</Link>
          </Button>
        }
      />
    );
  }
  return (
    <EmptyState
      icon={MailX}
      headingLevel={2}
      title="We couldn't accept the invite"
      description="Something went wrong on our side. Try again in a moment."
      actions={
        <Button
          variant="primary"
          onClick={() => {
            setOutcome({ kind: 'pending' });
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </Button>
      }
    />
  );
}

/** `/invite/:token`: sign in first, then accept. */
export default function Invite() {
  const { status, user } = useAuth();
  if (status === 'signed-in' && user !== null) {
    return (
      <main className="bg-card text-foreground flex min-h-dvh items-center justify-center px-6 py-12">
        <h1 className="sr-only">Invite</h1>
        <Accepting uid={user.uid} email={user.email} />
      </main>
    );
  }
  return (
    <div className="bg-card text-foreground flex min-h-dvh flex-wrap">
      <BrandPanel />
      <main className="flex flex-[1_1_480px] items-center justify-center px-6 py-12">
        {status === 'loading' ? (
          <SkeletonGroup
            label="Checking your session"
            className="flex w-full max-w-[360px] flex-col gap-3"
          >
            <Skeleton className="h-6 w-2/3" />
            <Skeleton className="h-10 w-full" />
          </SkeletonGroup>
        ) : (
          <SignInForm
            title="You're invited to Locapush"
            description="Sign in with the address the invite was sent to. We'll add you to the workspace."
            extra={null}
          />
        )}
      </main>
    </div>
  );
}
