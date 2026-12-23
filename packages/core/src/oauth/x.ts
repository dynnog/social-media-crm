import { z } from 'zod';
import {
  encodeParams,
  FORM_HEADERS,
  withQuery,
  type HttpClient,
  type Params,
} from '../adapters/http-client.js';
import { toHandle } from '../adapters/live-shared.js';
import { toBase64Url, utf8 } from '../crypto/encoding.js';
import { expiryFrom, requestJson, tokenResponseSchema } from './request.js';
import {
  OAuthRejectedError,
  type OAuthClientConfig,
  type OAuthProvider,
  type OAuthTokens,
} from './shared.js';

const TOKEN_URL = 'https://api.x.com/2/oauth2/token';
/**
 * `offline.access` is what makes X issue a refresh token. `follows.read` is only for
 * importing contacts, and logins from before it was added have to be renewed for that.
 */
const SCOPES = 'tweet.read tweet.write users.read follows.read offline.access';

const basicAuth = (id: string, secret: string): string => {
  const encoded = toBase64Url(utf8(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`));
  // The header uses standard base64, not the URL-safe alphabet.
  const standard = encoded.replaceAll('-', '+').replaceAll('_', '/');
  return `Basic ${standard.padEnd(Math.ceil(standard.length / 4) * 4, '=')}`;
};

/** OAuth 2.0 with PKCE. Access tokens last two hours; each refresh token works once. */
export function createXOAuth(
  config: OAuthClientConfig,
  http: HttpClient,
  now: () => Date = () => new Date(),
): OAuthProvider {
  const requestTokens = async (params: Params): Promise<OAuthTokens> => {
    const { clientId, clientSecret } = config;
    const response = await requestJson(
      http,
      'X',
      {
        method: 'POST',
        url: TOKEN_URL,
        headers: {
          ...FORM_HEADERS,
          ...(clientSecret && { authorization: basicAuth(clientId, clientSecret) }),
        },
        body: encodeParams({ ...params, client_id: clientSecret ? undefined : clientId }),
      },
      tokenResponseSchema,
    );
    return {
      accessToken: response.access_token,
      refreshToken: response.refresh_token ?? null,
      expiresAt: expiryFrom(now(), response.expires_in),
    };
  };

  return {
    name: 'x',
    platforms: ['x'],

    authorizeUrl: ({ state, codeChallenge }) =>
      withQuery('https://x.com/i/oauth2/authorize', {
        response_type: 'code',
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        scope: SCOPES,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      }),

    async connect({ code, codeVerifier }) {
      const tokens = await requestTokens({
        grant_type: 'authorization_code',
        code,
        redirect_uri: config.redirectUri,
        code_verifier: codeVerifier,
      });
      const { data } = await requestJson(
        http,
        'X',
        {
          method: 'GET',
          url: 'https://api.x.com/2/users/me',
          headers: { authorization: `Bearer ${tokens.accessToken}` },
        },
        z.object({ data: z.object({ id: z.string(), username: z.string(), name: z.string() }) }),
      );
      return [
        {
          platform: 'x',
          platformAccountId: data.id,
          handle: toHandle(data.username),
          displayName: data.name || data.username,
          tokens,
        },
      ];
    },

    async refresh({ refreshToken }) {
      if (!refreshToken) throw new OAuthRejectedError('X issued no refresh token');
      const tokens = await requestTokens({ grant_type: 'refresh_token', refresh_token: refreshToken });
      return { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken };
    },
  };
}
