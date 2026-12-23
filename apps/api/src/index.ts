import type { AdapterRegistry, Repositories } from '@social-crm/core';
import { createAccountService, type AccountService } from './services/account.service.js';
import { createCommentService, type CommentService } from './services/comment.service.js';
import { createCrmService, type CrmService } from './services/crm.service.js';
import { createFeedService, type FeedService } from './services/feed.service.js';
import {
  createOAuthService,
  type LiveOAuth,
  type OAuthService,
} from './services/oauth.service.js';
import { createSyncService, type ReadLimits, type SyncService } from './services/sync.service.js';

export type { AccountService, CommentService, CrmService, FeedService, OAuthService, SyncService };

export interface Services {
  accounts: AccountService;
  feed: FeedService;
  comments: CommentService;
  crm: CrmService;
  oauth: OAuthService;
  sync: SyncService;
}

export const DEFAULT_X_READ_LIMITS: ReadLimits = { perSync: 100, perDay: 200 };

export interface ServiceDependencies {
  repositories: Repositories;
  adapters: AdapterRegistry;
  /** Present in live mode only. */
  live?: LiveOAuth;
  xReadLimits?: ReadLimits;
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
    now = () => new Date(),
    reportError = () => {},
  } = deps;
  const { accounts, posts, comments, contacts, outbox, oauthStates } = repositories;
  return {
    accounts: createAccountService({ accounts }),
    feed: createFeedService({ posts }),
    comments: createCommentService({
      accounts,
      posts,
      comments,
      contacts,
      outbox,
      adapters,
      reportError,
    }),
    crm: createCrmService({ contacts, posts, now }),
    oauth: createOAuthService({
      adapterMode: live ? 'live' : 'mock',
      accounts,
      oauthStates,
      live,
      now,
    }),
    sync: createSyncService({
      repositories,
      adapters,
      xReadLimits: deps.xReadLimits ?? DEFAULT_X_READ_LIMITS,
      now,
      reportError,
    }),
  };
}
