import {
  AnthropicAiProvider,
  createAdapterRegistry,
  createMetaOAuth,
  createThreadsOAuth,
  createXOAuth,
  LiveMetaAdapter,
  LiveXAdapter,
  MockAiProvider,
  MockMetaAdapter,
  MockXAdapter,
  type HttpClient,
  type OAuthProvider,
  type Repositories,
} from '@social-crm/core';
import type { Config } from './config.js';
import { createServices, type Services } from './index.js';
import { createCredentialStore } from './services/credential-store.js';

/** Builds the services for a configuration. Used by every entry point, HTTP or not. */
export function createRuntime(options: {
  config: Pick<
    Config,
    'platforms' | 'quotas' | 'xProfileCacheDays' | 'watchlistWindowDays' | 'ai' | 'briefingSchedule'
  >;
  repositories: Repositories;
  http: HttpClient;
  /** For the AI provider, which takes much longer to answer than the platforms. */
  aiHttp: HttpClient;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  reportError?: (error: unknown) => void;
}): Services {
  const { config, repositories, http, now = () => new Date(), reportError } = options;
  const { ai } = config;
  const common = {
    repositories,
    quotas: config.quotas,
    watchlistWindowDays: config.watchlistWindowDays,
    ai:
      ai.provider === 'anthropic'
        ? new AnthropicAiProvider({ ...ai, http: options.aiHttp })
        : new MockAiProvider(),
    aiConfigured: ai.isConfigured,
    briefingSchedule: config.briefingSchedule,
    now,
    reportError,
  };

  if (config.platforms.mode === 'mock') {
    const adapters = createAdapterRegistry([
      new MockMetaAdapter({ now }),
      new MockXAdapter({ now }),
    ]);
    return createServices({ ...common, adapters });
  }

  const { vault, oauth } = config.platforms;
  const providers: OAuthProvider[] = [
    ...(oauth.meta ? [createMetaOAuth(oauth.meta, http, now)] : []),
    ...(oauth.threads ? [createThreadsOAuth(oauth.threads, http, now)] : []),
    ...(oauth.x ? [createXOAuth(oauth.x, http, now)] : []),
  ];
  const { accounts, profiles } = repositories;
  const credentials = createCredentialStore({ accounts, vault, providers, now });
  const { accessTokenFor } = credentials;
  const adapters = createAdapterRegistry([
    new LiveMetaAdapter({
      http,
      accessTokenFor,
      appSecret: oauth.meta?.clientSecret ?? undefined,
      now,
      ...(options.sleep && { sleep: options.sleep }),
    }),
    new LiveXAdapter({
      http,
      accessTokenFor,
      profiles,
      profileMaxAgeDays: config.xProfileCacheDays,
      now,
    }),
  ]);
  return createServices({ ...common, adapters, live: { providers, vault, credentials } });
}
