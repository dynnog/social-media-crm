import { describeBriefingsLeft } from '@social-crm/core';
import { useState } from 'react';
import { formatTime } from '../../lib/labels';
import {
  useBriefings,
  useCapabilities,
  useGenerateBriefing,
  useUsage,
} from '../../lib/queries';
import { Button, ErrorState, Skeleton } from '../ui';
import { BriefingView } from './briefing-view';

/** The latest briefing, or an earlier one from the history. */
export function BriefingPanel() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const briefings = useBriefings();
  const capabilities = useCapabilities();
  const usage = useUsage();
  const generate = useGenerateBriefing(() => setSelectedId(null));
  const limitNotice = usage.data ? describeBriefingsLeft(usage.data.manualBriefings) : null;

  const items = briefings.data?.pages.flatMap((page) => page.items) ?? [];
  const shown = items.find((briefing) => briefing.id === selectedId) ?? items[0];

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">
          {capabilities.data?.aiProvider === 'mock' && 'Written by the free mock AI. '}
          {capabilities.data?.briefingScheduleEnabled && 'A new one is written every morning.'}
        </p>
        <Button
          variant="primary"
          disabled={generate.isPending || limitNotice !== null}
          onClick={() => generate.mutate()}
        >
          {generate.isPending ? 'Writing…' : 'Generate new briefing'}
        </Button>
      </div>
      {limitNotice && !generate.isPending && (
        <p className="mt-3 text-sm text-muted">{limitNotice}</p>
      )}
      {generate.isPending && (
        <p role="status" className="mt-3 text-sm text-muted">
          Writing your briefing. This can take a minute or two.
        </p>
      )}
      {generate.isError && (
        <div className="mt-3">
          <ErrorState
            title="Couldn't write a new briefing"
            error={generate.error}
            onRetry={limitNotice ? undefined : () => generate.mutate()}
          />
        </div>
      )}

      <div className="mt-4">
        {!briefings.data ? (
          briefings.isError ? (
            <ErrorState
              title="Couldn't load your briefings"
              error={briefings.error}
              onRetry={() => void briefings.refetch()}
            />
          ) : (
            <Skeleton label="Loading briefings" rows={3} rowClass="h-28" />
          )
        ) : !shown ? (
          <div className="rounded-xl border border-line bg-surface p-8 text-center">
            <p className="font-semibold">No briefings yet</p>
            <p className="mt-1 text-sm text-muted">
              Generate one to see what needs you today: comments, follow-ups and how your posts are
              doing.
            </p>
          </div>
        ) : (
          <>
            <BriefingView briefing={shown} />
            <section aria-label="History" className="mt-8 border-t border-line pt-4">
              <h2 className="font-bold">History</h2>
              <ul className="mt-3 space-y-2">
                {items.map((briefing) => (
                  <li key={briefing.id}>
                    <button
                      type="button"
                      aria-pressed={briefing.id === shown.id}
                      onClick={() => {
                        setSelectedId(briefing.id);
                        window.scrollTo(0, 0);
                      }}
                      className={`block w-full rounded-lg border bg-surface p-3 text-left text-sm hover:border-accent ${
                        briefing.id === shown.id ? 'border-accent' : 'border-line'
                      }`}
                    >
                      <time dateTime={briefing.createdAt} className="font-semibold">
                        {formatTime(briefing.createdAt)}
                      </time>
                      <span className="mt-1 line-clamp-1 text-muted">
                        {briefing.content.summary}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {briefings.hasNextPage && (
                <Button
                  className="mt-3 w-full"
                  disabled={briefings.isFetchingNextPage}
                  onClick={() => void briefings.fetchNextPage()}
                >
                  {briefings.isFetchNextPageError ? "Couldn't load more. Try again" : 'Show older'}
                </Button>
              )}
            </section>
          </>
        )}
      </div>
    </>
  );
}
