'use client';

import { useBilling } from '../../lib/queries';
import { signOut, useSession } from '../../lib/auth';
import { Button, ErrorState, Skeleton } from '../ui';
import { BillingPanel } from './billing-panel';
import { McpConsentPanel } from './mcp-consent-panel';
import { McpTokensPanel } from './mcp-tokens-panel';

function AccountPanel() {
  const session = useSession();
  if (session.status !== 'signedIn') return null;
  return (
    <section
      aria-label="Ura account"
      className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface p-4 text-sm"
    >
      <p className="min-w-0 break-words">
        Signed in to your Ura account{session.email && ' as '}
        {session.email && <strong>{session.email}</strong>}
      </p>
      <Button className="ml-auto" onClick={() => void signOut()}>
        Sign out
      </Button>
    </section>
  );
}

export function SettingsScreen({ returnedFrom = null }: { returnedFrom?: 'done' | 'mock' | null }) {
  const billing = useBilling();
  return (
    <div className="mx-auto max-w-2xl px-4 pb-10">
      <header className="pt-5 pb-4">
        <h1 className="text-xl font-bold tracking-tight">Settings</h1>
      </header>
      <main className="space-y-4">
        <AccountPanel />
        {billing.data ? (
          // On a personal installation, nothing is sold and .env has the one token.
          billing.data.plan && (
            <>
              <BillingPanel status={billing.data} plan={billing.data.plan} returnedFrom={returnedFrom} />
              <McpTokensPanel />
            </>
          )
        ) : billing.isError ? (
          <ErrorState
            title="Couldn't load your plan"
            error={billing.error}
            onRetry={() => void billing.refetch()}
          />
        ) : (
          <Skeleton label="Loading your plan" rows={1} rowClass="h-40" />
        )}
        <McpConsentPanel />
      </main>
    </div>
  );
}
