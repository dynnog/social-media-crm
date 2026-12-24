import { MAX_LINKEDIN_CSV_BYTES, MAX_X_FOLLOWING } from '@social-crm/core';
import Link from 'next/link';
import { useState } from 'react';
import { useAccounts, useImportLinkedIn, useImportXFollowing, useUsage } from '../../lib/queries';
import { Button, Drawer, ErrorText, FIELD, Pill } from '../ui';

const DEFAULT_X_LIMIT = 50;
const RESULT = 'rounded-lg border border-line bg-own p-3 text-sm';

const countOf = (amount: number, one: string, many: string): string =>
  `${amount} ${amount === 1 ? one : many}`;

function OverLimit({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <>
      {' '}
      Your plan has no room for {count} more.{' '}
      <Link href="/settings" className="font-semibold underline underline-offset-4">
        See plans
      </Link>
    </>
  );
}

function LinkedInImport() {
  const upload = useImportLinkedIn();
  const [file, setFile] = useState<File | null>(null);
  const isTooLarge = file !== null && file.size > MAX_LINKEDIN_CSV_BYTES;
  const { data: result } = upload;
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (file && !isTooLarge && !upload.isPending) upload.mutate(file);
      }}
    >
      <div className="space-y-2 text-sm text-muted">
        <p>
          On LinkedIn, open Settings, then Data privacy, then Get a copy of your data. Choose
          Connections and request the archive. LinkedIn e-mails you a file with Connections.csv in it.
        </p>
        <p>
          Names, profile links and jobs are imported. E-mail addresses are not. Contacts you already
          have stay as they are.
        </p>
      </div>
      <div>
        <label htmlFor="linkedin-csv" className="text-sm font-semibold">
          Connections.csv
        </label>
        <input
          id="linkedin-csv"
          type="file"
          accept=".csv,text/csv"
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            upload.reset();
          }}
          className={`${FIELD} mt-2`}
        />
      </div>
      {(isTooLarge || upload.isError) && (
        <p role="alert" className="text-sm text-danger">
          {isTooLarge && 'This file is larger than 2 MB.'}
          {!isTooLarge && upload.error && <ErrorText error={upload.error} />}
        </p>
      )}
      <Button
        type="submit"
        variant="primary"
        disabled={!file || isTooLarge || upload.isPending || upload.isSuccess}
      >
        {upload.isPending ? 'Importing…' : 'Import connections'}
      </Button>
      <div role="status">
        {result && (
          <p className={RESULT}>
            {countOf(result.imported, 'contact', 'contacts')} imported, {result.skipped} skipped
            because you already have them
            {result.invalid > 0 && `, ${result.invalid} without a usable profile link`}.
            <OverLimit count={result.overLimit} />
          </p>
        )}
      </div>
    </form>
  );
}

function XFollowingImport() {
  const accounts = useAccounts();
  const usage = useUsage();
  const importing = useImportXFollowing();
  const [chosenId, setChosenId] = useState('');
  const [limit, setLimit] = useState(String(DEFAULT_X_LIMIT));
  const [addToFeed, setAddToFeed] = useState(false);
  const options = (accounts.data ?? []).filter(
    (account) => account.platform === 'x' && account.status === 'active',
  );
  const connectedAccountId = chosenId || options[0]?.id;
  const isValidLimit =
    /^\d+$/.test(limit) && Number(limit) >= 1 && Number(limit) <= MAX_X_FOLLOWING;
  const isUsedUp =
    usage.data?.x.accounts.some(
      (account) => account.connectedAccountId === connectedAccountId && account.followingImported,
    ) ?? false;
  const { data: result } = importing;

  if (accounts.data && options.length === 0) {
    return (
      <p className="text-sm text-muted">
        Connect an X account in the feed first, or reconnect the one you have.
      </p>
    );
  }
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!connectedAccountId || !isValidLimit || isUsedUp || importing.isPending) return;
        importing.mutate({ connectedAccountId, limit: Number(limit), addToFeed });
      }}
    >
      <p className="text-sm text-muted">
        X charges for every account it returns, also for those you already have. The import stops at
        your spending limit for X. You can do this once a month for each X account.
      </p>
      <div>
        <label htmlFor="x-account" className="text-sm font-semibold">
          X account
        </label>
        <select
          id="x-account"
          value={connectedAccountId ?? ''}
          onChange={(event) => setChosenId(event.target.value)}
          className={`${FIELD} mt-2`}
        >
          {options.map((account) => (
            <option key={account.id} value={account.id}>
              @{account.handle}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="x-limit" className="text-sm font-semibold">
          How many ({MAX_X_FOLLOWING} at most)
        </label>
        <input
          id="x-limit"
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_X_FOLLOWING}
          value={limit}
          aria-invalid={!isValidLimit}
          onChange={(event) => setLimit(event.target.value)}
          className={`${FIELD} mt-2`}
        />
      </div>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={addToFeed}
          onChange={(event) => setAddToFeed(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-accent"
        />
        <span>
          Add directly to feed
          <span className="block text-muted">Every sync then also pays for their new posts.</span>
        </span>
      </label>
      {isUsedUp && !result && (
        <p className="text-sm text-muted">
          You have already imported from this account this month. You can again from{' '}
          {usage.data?.monthEndsAt.slice(0, 10)}.
        </p>
      )}
      {importing.isError && (
        <p role="alert" className="text-sm text-danger">
          <ErrorText error={importing.error} />
        </p>
      )}
      <Button
        type="submit"
        variant="primary"
        disabled={!connectedAccountId || !isValidLimit || isUsedUp || importing.isPending}
      >
        {importing.isPending ? 'Importing…' : 'Import from X'}
      </Button>
      <div role="status">
        {result && (
          <p className={RESULT}>
            {countOf(result.imported, 'contact', 'contacts')} imported, {result.skipped} skipped
            because you already have them.
            <OverLimit count={result.overLimit} />
            {result.budgetLimited &&
              ' Your spending limit for X left no room for more.'}
          </p>
        )}
      </div>
    </form>
  );
}

const SOURCES = { linkedin: 'LinkedIn CSV', x: 'X Following' } as const;

export function ImportContactsModal({ onClose }: { onClose: () => void }) {
  const [source, setSource] = useState<keyof typeof SOURCES>('linkedin');
  return (
    <Drawer title="Import contacts" closeOnBackdrop={false} onClose={onClose}>
      {() => (
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
          <div role="group" aria-label="Import from" className="flex gap-2">
            {(['linkedin', 'x'] as const).map((option) => (
              <Pill key={option} active={option === source} onClick={() => setSource(option)}>
                {SOURCES[option]}
              </Pill>
            ))}
          </div>
          {source === 'linkedin' ? <LinkedInImport /> : <XFollowingImport />}
        </div>
      )}
    </Drawer>
  );
}
