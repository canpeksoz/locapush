import type { ReactNode } from 'react';
import { PUBLIC_SITE } from '@locapush/shared';
import { Check } from 'lucide-react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/auth/auth-context';
import { Button } from '@/ui';
import type { SignInState } from '../routes';
import { REQUEST_ACCESS_URL } from './NotAMember';

/**
 * Which sign-in methods this release shows (brief 3.1 "Auth"). GitHub and the email magic link
 * keep their slots in the form but are not rendered until the server side exists; turning one on
 * is a change to this table plus its handler, not a redesign of the page.
 */
export const SIGN_IN_METHODS = { google: true, github: false, magicLink: false } as const;

const BENEFITS = [
  "Fix a typo and it's live in your app minutes later.",
  'Auto translate into 50+ languages, review what matters.',
  'Every release is versioned. Roll back in one click.',
];

const PREVIEW = [
  ['auth.', 'keep_it.dismiss_action', 'Not now', 'Şimdi değil', 'Ahora no'],
  [
    'auth.',
    'migration.failed_action',
    'Contact support',
    'Destek ile iletişime geçin',
    'Contacta con soporte',
  ],
  [
    'paywall.',
    'cta.start_trial',
    'Start free trial',
    'Ücretsiz denemeyi başlat',
    'Comenzar prueba gratis',
  ],
  [
    'paywall.',
    'cta.restore',
    'Restore purchases',
    'Satın alımları geri yükle',
    'Restaurar compras',
  ],
  ['settings.', 'account.delete', 'Delete account', 'Hesabı sil', 'Eliminar cuenta'],
] as const;

/** Where to land after signing in: the route that sent the visitor here, or the root. */
export function returnPath(state: unknown): string {
  const from = (state as SignInState | null)?.from;
  if (from === undefined || typeof from.pathname !== 'string') return '/';
  // Never bounce back to the sign-in or an off-site path.
  if (!from.pathname.startsWith('/') || from.pathname.startsWith('//')) return '/';
  if (from.pathname === '/signin') return '/';
  return `${from.pathname}${from.search ?? ''}${from.hash ?? ''}`;
}

/** The left half of the Auth board: wordmark, headline, three benefits, a product preview. */
export function BrandPanel() {
  return (
    <section
      aria-label="About Locapush"
      className="bg-background border-border hidden flex-[1_1_520px] flex-col gap-10 overflow-hidden border-r px-16 py-12 md:flex"
    >
      <div className="flex items-center gap-2.5">
        <img
          src="/locapush-icon.png"
          alt=""
          aria-hidden="true"
          className="size-7 shrink-0 rounded-[22%]"
        />
        <span className="text-[16px] font-semibold">Locapush</span>
      </div>
      <div className="flex max-w-[520px] flex-col gap-5">
        <p className="m-0 text-[36px] leading-[44px] font-semibold tracking-[-0.02em]">
          Update your app&apos;s text without a store release.
        </p>
        <ul className="text-muted-foreground m-0 flex list-none flex-col gap-3 p-0 text-[14px]">
          {BENEFITS.map((benefit) => (
            <li key={benefit} className="flex items-start gap-2.5">
              <Check
                aria-hidden="true"
                className="text-success-dot mt-px size-[18px] shrink-0"
                strokeWidth={1.5}
              />
              {benefit}
            </li>
          ))}
        </ul>
      </div>
      <div
        aria-hidden="true"
        className="border-border bg-card shadow-overlay -mr-36 flex min-h-[280px] flex-1 flex-col overflow-hidden rounded-[12px] border"
      >
        <div className="border-border flex items-center gap-2.5 border-b px-4 py-3 text-[13px]">
          <span className="font-semibold">Keys</span>
          <span className="text-muted-foreground">544</span>
          <span className="flex-1" />
          <span className="text-muted-foreground inline-flex items-center gap-1.5 text-[12px]">
            <span className="bg-success-dot size-1.5 rounded-full" />
            Live v8
          </span>
          <span className="bg-primary text-primary-foreground rounded-control inline-flex h-[26px] items-center px-2.5 text-[12px] font-medium">
            Publish
          </span>
        </div>
        {PREVIEW.map(([ns, key, en, tr, es], index) => (
          <div
            key={key}
            className={`border-border-hairline grid grid-cols-[220px_1fr_1fr_1fr] gap-4 border-b px-4 py-3 text-[12px] ${index % 2 ? 'bg-zebra' : ''}`}
          >
            <span className="font-mono">
              <span className="text-muted-foreground">{ns}</span>
              {key}
            </span>
            <span className="text-muted-foreground">{en}</span>
            <span>{tr}</span>
            <span>{es}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4">
      <path
        fill="#4285F4"
        d="M22.6 12.2c0-.7-.1-1.4-.2-2H12v3.9h5.9a5 5 0 0 1-2.2 3.3v2.7h3.6c2.1-1.9 3.3-4.8 3.3-7.9z"
      />
      <path
        fill="#34A853"
        d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.7c-1 .7-2.2 1.1-3.7 1.1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.8A11 11 0 0 0 12 23z"
      />
      <path fill="#FBBC05" d="M5.8 14.2a6.6 6.6 0 0 1 0-4.3V7.1H2.1a11 11 0 0 0 0 9.9z" />
      <path
        fill="#EA4335"
        d="M12 5.4c1.6 0 3.1.6 4.2 1.7l3.2-3.2A11 11 0 0 0 2.1 7.1l3.7 2.8C6.7 7.3 9.1 5.4 12 5.4z"
      />
    </svg>
  );
}

/** Early access is invite-only: say so where a new visitor lands, with a way in and a way back. */
export function EarlyAccessNote() {
  return (
    <p className="text-muted-foreground border-border m-0 border-t pt-4 text-[13px]">
      New to Locapush? Early access is invite-only.{' '}
      <a className="text-foreground underline underline-offset-2" href={REQUEST_ACCESS_URL}>
        Request access
      </a>{' '}
      or{' '}
      <a className="text-foreground underline underline-offset-2" href={PUBLIC_SITE.website}>
        read what it does
      </a>
      .
    </p>
  );
}

/** The right half: the form. Shared by `/signin` and the invite page's signed-out state. */
export function SignInForm({
  title = 'Sign in',
  description = 'Open your Locapush workspace.',
  extra,
}: {
  title?: string;
  description?: ReactNode;
  extra?: ReactNode;
}) {
  const { status, message, signIn } = useAuth();
  return (
    <div className="flex w-full max-w-[360px] flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-[20px] leading-7 font-semibold">{title}</h1>
        <p className="text-muted-foreground m-0 text-[14px]">{description}</p>
      </div>
      <div className="flex flex-col gap-2">
        {SIGN_IN_METHODS.google && (
          <Button
            size="lg"
            className="w-full"
            onClick={() => {
              void signIn();
            }}
          >
            <GoogleMark />
            Continue with Google
          </Button>
        )}
        {/* GitHub slot: SIGN_IN_METHODS.github */}
      </div>
      {/* Email magic-link slot ("or" divider, Work email, "Email me a sign in link"): SIGN_IN_METHODS.magicLink */}
      {message !== null && (
        <p
          role="alert"
          className={
            status === 'wrong-domain'
              ? 'text-destructive m-0 text-[13px]'
              : 'text-muted-foreground m-0 text-[13px]'
          }
        >
          {message}
        </p>
      )}
      <p className="text-muted-foreground m-0 text-[13px]">
        Sign in with the Google account your workspace invited.
      </p>
      {extra === undefined ? <EarlyAccessNote /> : extra}
    </div>
  );
}

/** `/signin` (Auth artboard, PDF p9-10; mobile MSignIn, p41). */
export default function SignIn() {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'signed-in') return <Navigate to={returnPath(location.state)} replace />;
  return (
    <div className="bg-card text-foreground flex min-h-dvh flex-wrap">
      <BrandPanel />
      <main className="flex flex-[1_1_480px] flex-col items-center justify-center gap-10 px-6 py-12">
        {/* MSignIn (390): the brand panel shrinks to the wordmark and the headline. */}
        <div className="flex w-full max-w-[360px] flex-col gap-4 md:hidden">
          <div className="flex items-center gap-2.5">
            <img
              src="/locapush-icon.png"
              alt=""
              aria-hidden="true"
              className="size-7 shrink-0 rounded-[22%]"
            />
            <span className="text-[16px] font-semibold">Locapush</span>
          </div>
          <p className="m-0 text-[24px] leading-8 font-semibold tracking-[-0.01em]">
            Update your app&apos;s text without a store release.
          </p>
        </div>
        <SignInForm />
      </main>
    </div>
  );
}
