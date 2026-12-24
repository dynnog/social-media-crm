import {
  describeSpending,
  type AccountOverview,
  type Capabilities,
  type OAuthProviderName,
  type Platform,
  type SyncReport,
  type SyncStatus,
} from '@social-crm/core';
import { useEffect, useState, type ReactNode } from 'react';
import { loginUrl } from '../lib/api-client';
import { needsLogin } from '../lib/auth';
import { formatTime, PLATFORM_LABELS } from '../lib/labels';
import { useCapabilities, useStartLogin, useSync, useUsage } from '../lib/queries';
import { PlatformIcon } from './platform-icon';
import { Button, ErrorText } from './ui';

const LOGINS: { provider: OAuthProviderName; label: string; platforms: Platform[] }[] = [
  {
    provider: 'meta',
    label: 'Connect Meta (Instagram, Facebook)',
    platforms: ['instagram', 'facebook'],
  },
  { provider: 'threads', label: 'Connect Threads', platforms: ['threads'] },
  { provider: 'x', label: 'Connect X', platforms: ['x'] },
];

const SYNC_LABELS: Record<SyncStatus, string> = {
  ok: 'Synced',
  budget_limited: 'Stopped at the spending limit',
  rate_limited: "Stopped by the platform's rate limit",
  auth_expired: 'Needs reconnecting',
  failed: 'Sync failed',
};

const nameOf = (account: AccountOverview): string =>
  `@${account.handle} on ${PLATFORM_LABELS[account.platform]}`;

const countOf = (count: number, noun: string): string =>
  `${count} new ${noun}${count === 1 ? '' : 's'}`;

function describeSync(report: SyncReport): string {
  if (report.newPosts + report.newComments > 0) {
    return `${countOf(report.newPosts, 'post')}, ${countOf(report.newComments, 'comment')}.`;
  }
  return report.accounts.every((account) => account.status === 'ok')
    ? 'Everything is up to date.'
    : 'Nothing new was loaded.';
}

/** Tells the user how a login ended, once, after the platform sent them back here. */
function useLoginResult(): string | null {
  const [result, setResult] = useState<string | null>(null);
  useEffect(() => {
    const url = new URL(window.location.href);
    const outcome = url.searchParams.get('login');
    if (!outcome) return;
    url.searchParams.delete('login');
    window.history.replaceState(null, '', url);
    setResult(
      outcome === 'connected'
        ? 'Account connected. Sync to load its posts.'
        : 'No account was connected, because access was declined.',
    );
  }, []);
  return result;
}

function LoginLink({ provider, children }: { provider: OAuthProviderName; children: ReactNode }) {
  const start = useStartLogin();
  // A link cannot say who is signed in, so there the way to the platform is asked for first.
  if (needsLogin()) {
    return (
      <span className="inline-flex flex-col gap-1">
        <Button disabled={start.isPending} onClick={() => start.mutate(provider)}>
          {children}
        </Button>
        {start.isError && (
          <span role="alert" className="max-w-xs text-sm text-danger">
            <ErrorText error={start.error} />
          </span>
        )}
      </span>
    );
  }
  return (
    <a
      href={loginUrl(provider)}
      className="inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-semibold"
    >
      {children}
    </a>
  );
}

function ReconnectPrompt({
  account,
  capabilities,
}: {
  account: AccountOverview;
  capabilities: Capabilities | undefined;
}) {
  const login = LOGINS.find(({ platforms }) => platforms.includes(account.platform));
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger bg-surface p-3 text-sm">
      <p>
        <strong>{nameOf(account)}</strong> needs to be reconnected before it can sync or reply.
      </p>
      {login && capabilities?.oauthEnabled[login.provider] && (
        <LoginLink provider={login.provider}>Reconnect</LoginLink>
      )}
    </div>
  );
}

function ConnectOptions({ capabilities }: { capabilities: Capabilities }) {
  if (capabilities.adapterMode === 'mock') {
    return (
      <p className="text-sm text-muted">
        These are demo accounts. Nothing you send is published anywhere.
      </p>
    );
  }
  const available = LOGINS.filter(({ provider }) => capabilities.oauthEnabled[provider]);
  if (available.length === 0) {
    return (
      <p className="text-sm text-muted">
        To connect accounts, add your app credentials to .env. See .env.example.
      </p>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {available.map(({ provider, label }) => (
        <LoginLink key={provider} provider={provider}>
          {label}
        </LoginLink>
      ))}
    </div>
  );
}

export function StatusPanel({ accounts }: { accounts: AccountOverview[] }) {
  const capabilities = useCapabilities();
  const usage = useUsage();
  const sync = useSync();
  const loginResult = useLoginResult();
  const expired = accounts.filter((account) => account.status !== 'active');
  const problems = (sync.data?.accounts ?? []).filter((result) => result.message !== null);

  return (
    <header className="space-y-3 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-bold tracking-tight">Feed</h1>
        {capabilities.data && (
          <span
            className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
              capabilities.data.adapterMode === 'live'
                ? 'border-accent text-accent'
                : 'border-line text-muted'
            }`}
          >
            {capabilities.data.adapterMode === 'live' ? 'Live mode' : 'Mock mode'}
          </span>
        )}
        <Button className="ml-auto" disabled={sync.isPending} onClick={() => sync.mutate()}>
          {sync.isPending ? 'Syncing…' : 'Sync now'}
        </Button>
      </div>

      <div role="status" className="text-sm text-muted">
        {sync.data ? describeSync(sync.data) : sync.isIdle && loginResult}
      </div>
      {(sync.isError || problems.length > 0) && (
        <ul role="alert" className="space-y-1 rounded-xl border border-line bg-surface p-3 text-sm">
          {sync.isError && <li>Couldn't sync. {sync.error.message}</li>}
          {problems.map((result) => {
            const account = accounts.find(({ id }) => id === result.connectedAccountId);
            return (
              <li key={result.connectedAccountId}>
                {account && <strong>{nameOf(account)}: </strong>}
                {result.message}
              </li>
            );
          })}
        </ul>
      )}

      {expired.map((account) => (
        <ReconnectPrompt key={account.id} account={account} capabilities={capabilities.data} />
      ))}

      <details className="rounded-xl border border-line bg-surface text-sm">
        <summary className="cursor-pointer p-3 font-semibold">
          Accounts ({accounts.length})
        </summary>
        <div className="space-y-3 border-t border-line p-3">
          {accounts.length > 0 && (
            <ul aria-label="Connected accounts" className="space-y-2">
              {accounts.map((account) => (
                <li key={account.id} className="flex flex-wrap items-center gap-x-2">
                  <PlatformIcon platform={account.platform} />
                  <span className="font-medium">{nameOf(account)}</span>
                  <span
                    className={`ml-auto ${account.status === 'active' ? 'text-muted' : 'text-danger'}`}
                  >
                    {account.status !== 'active'
                      ? 'Needs reconnecting'
                      : account.lastSync
                        ? `${SYNC_LABELS[account.lastSync.status]}, ${formatTime(account.lastSync.at)}`
                        : 'Connected, not synced yet'}
                  </span>
                  {usage.data && (
                    <span className="w-full text-xs text-muted empty:hidden">
                      {describeSpending(usage.data, account.id)}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {capabilities.data && <ConnectOptions capabilities={capabilities.data} />}
        </div>
      </details>
    </header>
  );
}
