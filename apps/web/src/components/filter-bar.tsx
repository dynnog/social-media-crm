import { FEED_SOURCE_TYPES, type ConnectedAccount } from '@social-crm/core';
import type { ReactNode } from 'react';
import type { FeedFilters } from '../lib/api-client';
import { AVAILABLE_PLATFORMS, PLATFORM_LABELS, SOURCE_LABELS } from '../lib/labels';
import { PlatformIcon } from './platform-icon';
import { Pill } from './ui';

export const NO_FILTERS: FeedFilters = {
  platform: null,
  connectedAccountId: null,
  feedSourceType: null,
  contactId: null,
  needsReply: null,
  sinceDays: null,
};

const RECENT_DAYS = 3;

function SourceTab(props: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={props.active}
      onClick={props.onClick}
      className={`-mb-px min-h-10 shrink-0 border-b-2 text-sm font-semibold ${
        props.active ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'
      }`}
    >
      {props.children}
    </button>
  );
}

export function FilterBar({
  filters,
  accounts,
  needsReplyCount,
  onChange,
}: {
  filters: FeedFilters;
  accounts: ConnectedAccount[];
  /** Under the other filters. `undefined` while it is loading. */
  needsReplyCount: number | undefined;
  onChange: (filters: FeedFilters) => void;
}) {
  const selectable = accounts.filter(
    (account) => filters.platform === null || account.platform === filters.platform,
  );

  const selectPlatform = (platform: FeedFilters['platform']) => {
    const selected = accounts.find((account) => account.id === filters.connectedAccountId);
    // Keep the account only if it is on the new platform; otherwise nothing could match.
    const keepsAccount = platform === null || selected?.platform === platform;
    onChange({
      ...filters,
      platform,
      connectedAccountId: keepsAccount ? filters.connectedAccountId : null,
    });
  };

  const isTriaging = filters.needsReply !== null;
  const toggleNeedsReply = () =>
    onChange({
      ...filters,
      needsReply: isTriaging ? null : true,
      // Nothing on the watchlist can be answered here, so the two have no posts in common.
      feedSourceType: filters.feedSourceType === 'watchlist' ? null : filters.feedSourceType,
    });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-pressed={isTriaging}
          onClick={toggleNeedsReply}
          className={`inline-flex min-h-9 items-center gap-2 rounded-full border border-accent px-3 text-sm font-semibold ${
            isTriaging ? 'bg-accent text-on-accent' : 'bg-surface text-accent'
          }`}
        >
          Needs reply{' '}
          {needsReplyCount !== undefined && <span className="tabular-nums">{needsReplyCount}</span>}
        </button>
        <div role="group" aria-label="Platform" className="flex flex-wrap gap-2">
          <Pill active={filters.platform === null} onClick={() => selectPlatform(null)}>
            All platforms
          </Pill>
          {AVAILABLE_PLATFORMS.map((platform) => (
            <Pill
              key={platform}
              active={filters.platform === platform}
              onClick={() => selectPlatform(platform)}
            >
              <PlatformIcon platform={platform} />
              {PLATFORM_LABELS[platform]}
            </Pill>
          ))}
        </div>
        <Pill
          active={filters.sinceDays !== null}
          onClick={() =>
            onChange({ ...filters, sinceDays: filters.sinceDays === null ? RECENT_DAYS : null })
          }
        >
          Last {RECENT_DAYS} days
        </Pill>
        <select
          aria-label="Connected account"
          value={filters.connectedAccountId ?? ''}
          onChange={(event) =>
            onChange({ ...filters, connectedAccountId: event.target.value || null })
          }
          className="min-h-9 max-w-full rounded-full border border-line bg-surface px-3 text-sm font-medium"
        >
          <option value="">All accounts</option>
          {selectable.map((account) => (
            <option key={account.id} value={account.id}>
              @{account.handle} on {PLATFORM_LABELS[account.platform]}
            </option>
          ))}
        </select>
      </div>
      <div
        role="group"
        aria-label="Feed source"
        className="flex gap-6 overflow-x-auto overflow-y-hidden border-b border-line"
      >
        <SourceTab
          active={filters.feedSourceType === null}
          onClick={() => onChange({ ...filters, feedSourceType: null })}
        >
          All
        </SourceTab>
        {FEED_SOURCE_TYPES.map((source) => (
          <SourceTab
            key={source}
            active={filters.feedSourceType === source}
            onClick={() =>
              onChange({
                ...filters,
                feedSourceType: source,
                needsReply: source === 'watchlist' ? null : filters.needsReply,
              })
            }
          >
            {SOURCE_LABELS[source]}
          </SourceTab>
        ))}
      </div>
    </div>
  );
}
