'use client';

import type { ReactNode } from 'react';
import { needsLogin, useSession } from '../../lib/auth';
import { ErrorState, Skeleton } from '../ui';
import { SignIn } from './sign-in';

/** Shows the app to whoever is signed in, and to everyone where there are no logins. */
export function AuthGate({ children }: { children: (userId: string | null) => ReactNode }) {
  const session = useSession();
  if (!needsLogin()) return children(null);
  if (session.status === 'signedIn') return children(session.userId);
  return (
    <main className="mx-auto max-w-sm px-4 py-16">
      {session.status === 'loading' ? (
        <Skeleton label="Loading" rows={2} rowClass="h-24" />
      ) : session.status === 'misconfigured' ? (
        <ErrorState
          title="Nobody can sign in here yet"
          error={
            new Error(
              'NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY are missing. See .env.example.',
            )
          }
        />
      ) : (
        <SignIn />
      )}
    </main>
  );
}
