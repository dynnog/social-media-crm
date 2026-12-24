'use client';

import type { OAuthProviderName } from '@social-crm/core';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { completeLogin } from '../lib/api-client';
import { ErrorText, PRIMARY_BUTTON, Skeleton } from './ui';

const PLATFORMS: readonly string[] = ['meta', 'threads', 'x'] satisfies OAuthProviderName[];
const isProvider = (name: string | null): name is OAuthProviderName =>
  name !== null && PLATFORMS.includes(name);

type Outcome = { title: string; detail?: string; error?: Error };

async function finish(result: URLSearchParams): Promise<Outcome> {
  const provider = result.get('platform');
  if (!isProvider(provider)) return { title: 'There is nothing to connect here' };
  try {
    const { connectedAccountIds, leftOut } = await completeLogin(provider, {
      code: result.get('oauth_code') ?? undefined,
      state: result.get('oauth_state') ?? undefined,
    });
    if (connectedAccountIds.length === 0) {
      return { title: 'No account was connected', detail: 'Access was declined.' };
    }
    const count = connectedAccountIds.length;
    return {
      title: count === 1 ? 'Account connected' : `${count} accounts connected`,
      detail:
        leftOut > 0
          ? `Your plan has no room for ${leftOut} more, so ${leftOut === 1 ? 'it was' : 'they were'} left out.`
          : 'Sync to load the posts.',
    };
  } catch (error) {
    return {
      title: "Couldn't connect the account",
      error: error instanceof Error ? error : new Error('Something went wrong.'),
    };
  }
}

/** Where a platform's login ends. Only this page knows who is signed in, so it finishes the job. */
export function ConnectScreen() {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  /** A login can be finished once, and React runs effects twice during development. */
  const hasStarted = useRef(false);
  useEffect(() => {
    if (hasStarted.current) return;
    hasStarted.current = true;
    const result = new URLSearchParams(window.location.hash.slice(1));
    // It holds a code that nobody should find in the history of the browser.
    window.history.replaceState(null, '', window.location.pathname);
    void finish(result).then(setOutcome);
  }, []);

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      {!outcome ? (
        <Skeleton label="Connecting your account" rows={1} rowClass="h-32" />
      ) : (
        <div role="status" className="rounded-xl border border-line bg-surface p-8 text-center">
          <h1 className="font-semibold">{outcome.title}</h1>
          <p className="mt-1 text-sm text-muted">
            {outcome.error ? <ErrorText error={outcome.error} /> : outcome.detail}
          </p>
          <Link href="/" className={`${PRIMARY_BUTTON} mt-4`}>
            Go to the feed
          </Link>
        </div>
      )}
    </main>
  );
}
