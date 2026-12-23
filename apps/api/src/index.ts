import {
  MockAiProvider,
  type AdapterRegistry,
  type AiProvider,
  type Repositories,
} from '@social-crm/core';
import { createAccountService, type AccountService } from './services/account.service.js';
import {
  createBriefingService,
  type BriefingSchedule,
  type BriefingService,
} from './services/briefing.service.js';
import { createCommentService, type CommentService } from './services/comment.service.js';
import { createCrmService, type CrmService } from './services/crm.service.js';
import { createFeedService, type FeedService } from './services/feed.service.js';
import {
  createOAuthService,
  type LiveOAuth,
  type OAuthService,
} from './services/oauth.service.js';
import { createSyncService, type SyncService } from './services/sync.service.js';
import type { ReadLimits } from './services/x-budget.js';

export type {
  AccountService,
  BriefingService,
  CommentService,
  CrmService,
  FeedService,
  OAuthService,
  SyncService,
};

export interface Services {
  accounts: AccountService;
  feed: FeedService;
  comments: CommentService;
  crm: CrmService;
  briefings: BriefingService;
  oauth: OAuthService;
  sync: SyncService;
}

export const DEFAULT_X_READ_LIMITS: ReadLimits = { perSync: 100, perDay: 200 };
export const DEFAULT_WATCHLIST_WINDOW_DAYS = 3;

export const DEFAULT_BRIEFING_SCHEDULE: BriefingSchedule = {
  enabled: false,
  hour: 8,
  timeZone: undefined,
};

export interface ServiceDependencies {
  repositories: Repositories;
  adapters: AdapterRegistry;
  /** Present in live mode only. */
  live?: LiveOAuth;
  xReadLimits?: ReadLimits;
  /** How far back sync reads the posts of watched accounts. */
  watchlistWindowDays?: number;
  /** Writes briefings and drafts. The mock, if left out. */
  ai?: AiProvider;
  /** Whether there is an API key for a real provider, used or not. */
  aiConfigured?: boolean;
  /** When `generateScheduledBriefing` is due. Something else has to call it. */
  briefingSchedule?: BriefingSchedule;
  now?: () => Date;
  /** Receives failures that do not stop a request, or whose details the user is not shown. */
  reportError?: ((error: unknown) => void) | undefined;
}

/**
 * Single entry point for every client: the REST server and the MCP server both
 * call this, usually through `createRuntime` in `runtime.ts`. Deliberately free of
 * HTTP server imports; those are in `server.ts`.
 */
export function createServices(deps: ServiceDependencies): Services {
  const {
    repositories,
    adapters,
    live = null,
    ai = new MockAiProvider(),
    aiConfigured = ai.name !== 'mock',
    briefingSchedule = DEFAULT_BRIEFING_SCHEDULE,
    xReadLimits = DEFAULT_X_READ_LIMITS,
    watchlistWindowDays = DEFAULT_WATCHLIST_WINDOW_DAYS,
    now = () => new Date(),
    reportError = () => {},
  } = deps;
  const { accounts, posts, comments, contacts, briefings, outbox, oauthStates, usage } =
    repositories;
  return {
    accounts: createAccountService({ accounts }),
    feed: createFeedService({ posts, now }),
    comments: createCommentService({
      accounts,
      posts,
      comments,
      contacts,
      outbox,
      adapters,
      reportError,
    }),
    crm: createCrmService({ accounts, contacts, posts, usage, adapters, xReadLimits, now }),
    briefings: createBriefingService({
      accounts,
      posts,
      contacts,
      briefings,
      ai,
      schedule: briefingSchedule,
      now,
    }),
    oauth: createOAuthService({
      settings: {
        adapterMode: live ? 'live' : 'mock',
        aiProvider: ai.name,
        aiConfigured,
        briefingScheduleEnabled: briefingSchedule.enabled,
      },
      accounts,
      oauthStates,
      live,
      now,
    }),
    sync: createSyncService({
      repositories,
      adapters,
      xReadLimits,
      watchlistWindowDays,
      now,
      reportError,
    }),
  };
}
