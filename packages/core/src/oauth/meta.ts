import { z } from 'zod';
import { withQuery, type HttpClient, type Params } from '../adapters/http-client.js';
import { GRAPH_API } from '../adapters/live-meta.adapter.js';
import { toHandle } from '../adapters/live-shared.js';
import { hmacSha256Hex } from '../crypto/encoding.js';
import { expiryFrom, requestJson, tokenResponseSchema } from './request.js';
import {
  OAuthRejectedError,
  type AuthorizedAccount,
  type OAuthClientConfig,
  type OAuthProvider,
} from './shared.js';

const SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_read_user_content',
  'pages_manage_engagement',
  'instagram_basic',
  'instagram_manage_comments',
  // Business Discovery, for the watchlist.
  'instagram_manage_insights',
].join(',');

const pagesSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      username: z.string().optional(),
      access_token: z.string().min(1),
      instagram_business_account: z
        .object({ id: z.string(), username: z.string(), name: z.string().optional() })
        .optional(),
    }),
  ),
});

/** Swaps a valid user token for one that lasts about 60 days. */
export async function exchangeForLongLivedToken(
  config: OAuthClientConfig,
  http: HttpClient,
  accessToken: string,
  now: () => Date = () => new Date(),
): Promise<{ accessToken: string; expiresAt: string | null }> {
  const response = await requestJson(
    http,
    'Meta',
    {
      method: 'GET',
      url: withQuery(`${GRAPH_API}/oauth/access_token`, {
        grant_type: 'fb_exchange_token',
        client_id: config.clientId,
        client_secret: config.clientSecret ?? undefined,
        fb_exchange_token: accessToken,
      }),
    },
    tokenResponseSchema,
  );
  return { accessToken: response.access_token, expiresAt: expiryFrom(now(), response.expires_in) };
}

/**
 * Facebook Login, for Pages and the Instagram business accounts linked to them.
 *
 * Accounts are stored with their Page's token. A Page token obtained through a
 * long-lived user token has no expiry date, so there is nothing to refresh: it
 * works until the user revokes it or changes their password.
 */
export function createMetaOAuth(
  config: OAuthClientConfig,
  http: HttpClient,
  now: () => Date = () => new Date(),
): OAuthProvider {
  return {
    name: 'meta',
    platforms: ['instagram', 'facebook'],

    authorizeUrl: ({ state }) =>
      withQuery('https://www.facebook.com/v27.0/dialog/oauth', {
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        response_type: 'code',
        scope: SCOPES,
        state,
      }),

    async connect({ code }) {
      const params: Params = {
        client_id: config.clientId,
        client_secret: config.clientSecret ?? undefined,
        redirect_uri: config.redirectUri,
        code,
      };
      const shortLived = await requestJson(
        http,
        'Meta',
        { method: 'GET', url: withQuery(`${GRAPH_API}/oauth/access_token`, params) },
        tokenResponseSchema,
      );
      const user = await exchangeForLongLivedToken(config, http, shortLived.access_token, now);
      const pages = await requestJson(
        http,
        'Meta',
        {
          method: 'GET',
          url: withQuery(`${GRAPH_API}/me/accounts`, {
            fields: 'id,name,username,access_token,instagram_business_account{id,username,name}',
            limit: 100,
            access_token: user.accessToken,
            appsecret_proof: await hmacSha256Hex(config.clientSecret ?? '', user.accessToken),
          }),
        },
        pagesSchema,
      );
      return pages.data.flatMap((page): AuthorizedAccount[] => {
        const tokens = { accessToken: page.access_token, refreshToken: null, expiresAt: null };
        const instagram = page.instagram_business_account;
        return [
          {
            platform: 'facebook',
            platformAccountId: page.id,
            handle: toHandle(page.username, page.id),
            displayName: page.name,
            tokens,
          },
          ...(instagram
            ? [
                {
                  platform: 'instagram' as const,
                  platformAccountId: instagram.id,
                  handle: toHandle(instagram.username),
                  displayName: instagram.name || instagram.username,
                  tokens,
                },
              ]
            : []),
        ];
      });
    },

    async refresh() {
      throw new OAuthRejectedError('Meta access has ended. Connect the account again.');
    },
  };
}
