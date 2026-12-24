import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/auth/auth-context';

export function SignInScreen() {
  const { status, message, signIn } = useAuth();

  return (
    <div className="flex min-h-dvh items-center justify-center px-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            <h1 className="text-lg font-semibold tracking-tight">Locapush</h1>
          </CardTitle>
          <CardDescription>Sign in with your work Google account.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Button
            className="w-full"
            onClick={() => {
              void signIn();
            }}
          >
            Sign in with Google
          </Button>
          {message !== null && (
            <p
              className={status === 'wrong-domain' ? 'text-destructive text-sm' : 'text-sm'}
              role="alert"
            >
              {message}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
