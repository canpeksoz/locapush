/**
 * The v2 root (lane A): theme, the v2 token scope, toasts, and the route table.
 *
 * The QueryClient, `AuthProvider` and `BrowserRouter` are the OLD app's, deliberately: `App.tsx`
 * mounts this inside them, so both UIs share one cache (a publish in one invalidates the other's
 * counts) and one auth session. This module is loaded only when `uiV2()` is true; with the flag
 * off its chunk is never fetched.
 */

import { ThemeProvider } from '@/theme/ThemeProvider';
import { ToastProvider, UiRoot } from '@/ui';
import { V2Routes } from './routes';
import { useAcceptInvitesOnSignIn } from './shell/accept-invites';

function V2Body() {
  useAcceptInvitesOnSignIn();
  return <V2Routes />;
}

export default function V2App() {
  return (
    <ThemeProvider>
      <UiRoot className="bg-card text-foreground min-h-dvh font-sans">
        <ToastProvider>
          <V2Body />
        </ToastProvider>
      </UiRoot>
    </ThemeProvider>
  );
}
