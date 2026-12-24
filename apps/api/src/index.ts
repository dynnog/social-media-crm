import {
  AuthUnavailableError,
  MockAiProvider,
  type AdapterRegistry,
  type AiProvider,
  type Repositories,
} from '@social-crm/core';
import type { TokenVerifier } from './auth/supabase-jwt.js';
import { MockBillingProvider } from './billing/mock.provider.js';
import type { BillingProvider } from './billing/provider.js';
import { DEFAULT_QUOTAS, type Quotas } from './quotas.js';
import { createAccountService, type AccountService } from './services/account.service.js';
import { createAuthService, type AuthService, type Identity } from './services/auth.service.js';
import { createBillingService, type BillingService } from './services/billing.service.js';
import {
  createBriefingService,
  type BriefingSchedule,
  type BriefingService,
} from './services/briefing.service.js';
import { createCommentService, type CommentService } from './services/comment.service.js';
import { createCrmService, type CrmService } from './services/crm.service.js';
import { createFeedService, type FeedService } from './services/feed.service.js';
import {
  createMcpAccessService,
  type McpAccess,
  type McpAccessService,
} from './services/mcp-access.service.js';
import { createMcpTokenService, type McpTokenService } from './services/mcp-token.service.js';
import {
  createOAuthService,
  type LiveOAuth,
  type OAuthService,
} from './services/oauth.service.js';
import { createPlanService } from './services/plan.service.js';
import { createSyncService, type SyncService } from './services/sync.service.js';
import { createUsageService, type UsageService } from './services/usage.service.js';

export type {
  AccountService,
  AuthService,
  BillingProvider,
  BillingService,
  BriefingService,
  CommentService,
  CrmService,
  FeedService,
  Identity,
  McpAccess,
  McpAccessService,
  McpTokenService,
  OAuthService,
  SyncService,
  TokenVerifier,
  UsageService,
};
export { DEFAULT_QUOTAS, type Quotas };

export interface Services {
  accounts: AccountService;
  feed: FeedService;
  comments: CommentService;
  crm: CrmService;
  briefings: BriefingService;
  oauth: OAuthService;
  sync: SyncService;
  usage: UsageService;
  auth: AuthService;
  billing: BillingService;
  mcpTokens: McpTokenService;
  mcpAccess: McpAccessService;
}

/** For an installation where anybody with an Ura account can sign in, each with their own plan. */
export interface MultiUserOptions {
  /** Checks access tokens. Left out where nobody signs in with one, as in the MCP server. */
  verify?: TokenVerifier | undefined;
  /** Takes the payments. The mock, if left out. */
  billing?: BillingProvider | undefined;
  /** Where the web app is, which is where payments return to. */
  webOrigins?: readonly string[] | undefined;
}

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
  /** Left out on a personal installation, which has one user, no logins and no plans. */
  multiUser?: MultiUserOptions | undefined;
  /** Those left out keep their defaults. With `multiUser`, plans take the place of some. */
  quotas?: Partial<Quotas>;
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
    multiUser,
    ai = new MockAiProvider(),
    aiConfigured = ai.name !== 'mock',
    briefingSchedule = DEFAULT_BRIEFING_SCHEDULE,
    watchlistWindowDays = DEFAULT_WATCHLIST_WINDOW_DAYS,
    now = () => new Date(),
    reportError = () => {},
  } = deps;
  const quotas = { ...DEFAULT_QUOTAS, ...deps.quotas };
  const { accounts, posts, comments, contacts, briefings, outbox, oauthStates, usage, users } =
    repositories;
  const hasPlans = multiUser !== undefined;
  const plans = createPlanService({
    hasPlans,
    users,
    billing: repositories.billing,
    accounts,
    quotas,
    now,
  });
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
      usage,
      plans,
      now,
      reportError,
    }),
    crm: createCrmService({ accounts, contacts, posts, usage, adapters, plans, now }),
    briefings: createBriefingService({
      accounts,
      posts,
      contacts,
      briefings,
      ai,
      usage,
      plans,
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
      plans,
      now,
    }),
    sync: createSyncService({
      repositories,
      adapters,
      plans,
      watchlistWindowDays,
      now,
      reportError,
    }),
    usage: createUsageService({
      accounts,
      contacts,
      usage,
      plans,
      timeZone: briefingSchedule.timeZone,
      now,
    }),
    auth: createAuthService({
      users,
      verify:
        multiUser?.verify ??
        (() => Promise.reject(new AuthUnavailableError('Nobody can sign in here.'))),
      now,
    }),
    billing: createBillingService({
      hasPlans,
      users,
      billing: repositories.billing,
      provider: multiUser?.billing ?? new MockBillingProvider(),
      plans,
      webOrigins: multiUser?.webOrigins ?? [],
      now,
      reportError,
    }),
    mcpTokens: createMcpTokenService({ tokens: repositories.mcpTokens, hasTokens: hasPlans }),
    mcpAccess: createMcpAccessService({ users, plans, now }),
  };
}
