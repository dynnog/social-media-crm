import { z } from 'zod';
import {
  encodeParams,
  FORM_HEADERS,
  withQuery,
  type HttpClient,
} from '../adapters/http-client.js';
import { THREADS_API } from '../adapters/live-meta.adapter.js';
import { toHandle } from '../adapters/live-shared.js';
import { expiryFrom, requestJson, tokenResponseSchema } from './request.js';
import type { OAuthClientConfig, OAuthProvider, OAuthTokens } from './shared.js';

const HOST = 'https://graph.threads.com';
const SCOPES = [
  'threads_basic',
  'threads_content_publish',
  'threads_read_replies',
  'threads_manage_replies',
  'threads_manage_mentions',
  // Reading other public profiles, for the watchlist.
  'threads_profile_discovery',
].join(',');

/** Threads has its own login and app credentials. Tokens last 60 days and can be renewed. */
export function createThreadsOAuth(
  config: OAuthClientConfig,
  http: HttpClient,
  now: () => Date = () => new Date(),
): OAuthProvider {
  const longLived = async (url: string): Promise<OAuthTokens> => {
    const response = await requestJson(
      http,
      'Threads',
      { method: 'GET', url },
      tokenResponseSchema,
    );
    return {
      accessToken: response.access_token,
      refreshToken: null,
      expiresAt: expiryFrom(now(), response.expires_in),
    };
  };

  return {
    name: 'threads',
    platforms: ['threads'],

    authorizeUrl: ({ state }) =>
      withQuery('https://threads.com/oauth/authorize', {
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        scope: SCOPES,
        response_type: 'code',
        state,
      }),

    async connect({ code }) {
      const shortLived = await requestJson(
        http,
        'Threads',
        {
          method: 'POST',
          url: `${HOST}/oauth/access_token`,
          headers: FORM_HEADERS,
          body: encodeParams({
            client_id: config.clientId,
            client_secret: config.clientSecret ?? undefined,
            grant_type: 'authorization_code',
            redirect_uri: config.redirectUri,
            code,
          }),
        },
        tokenResponseSchema,
      );
      const tokens = await longLived(
        withQuery(`${HOST}/access_token`, {
          grant_type: 'th_exchange_token',
          client_secret: config.clientSecret ?? undefined,
          access_token: shortLived.access_token,
        }),
      );
      // The token response has the user id as a number too large for JavaScript, so ask for it.
      const profile = await requestJson(
        http,
        'Threads',
        {
          method: 'GET',
          url: withQuery(`${THREADS_API}/me`, {
            fields: 'id,username,name',
            access_token: tokens.accessToken,
          }),
        },
        z.object({ id: z.string(), username: z.string(), name: z.string().optional() }),
      );
      return [
        {
          platform: 'threads',
          platformAccountId: profile.id,
          handle: toHandle(profile.username),
          displayName: profile.name || profile.username,
          tokens,
        },
      ];
    },

    refresh: ({ accessToken }) =>
      longLived(
        withQuery(`${HOST}/refresh_access_token`, {
          grant_type: 'th_refresh_token',
          access_token: accessToken,
        }),
      ),
  };
}
