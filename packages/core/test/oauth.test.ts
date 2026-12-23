import { describe, expect, it } from 'vitest';
import {
  createMetaOAuth,
  createPkce,
  createState,
  createThreadsOAuth,
  createXOAuth,
  exchangeForLongLivedToken,
  hashState,
  HttpNetworkError,
  OAuthFailedError,
  OAuthRejectedError,
  pkceChallenge,
} from '../src/index.js';
import { fakeHttp, type FakeReply, type SeenRequest } from './support/fake-http.js';

const now = () => new Date('2026-06-01T12:00:00.000Z');
const config = {
  clientId: 'client',
  clientSecret: 's3cret/+',
  redirectUri: 'http://127.0.0.1:4000/callback',
};
const callback = { code: 'the-code', codeVerifier: 'the-verifier' };
const paramsOf = (url: string) => Object.fromEntries(new URL(url).searchParams);

describe('state and PKCE', () => {
  it('matches the RFC 7636 example', async () => {
    expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('creates unpredictable values of the required length', async () => {
    const { codeVerifier, codeChallenge } = await createPkce();
    expect(codeVerifier).toMatch(/^[\w-]{43}$/);
    expect(codeChallenge).toBe(await pkceChallenge(codeVerifier));
    const state = createState();
    expect(state).toMatch(/^[\w-]{43}$/);
    expect(createState()).not.toBe(state);
    expect(await hashState(state)).not.toBe(state);
  });
});

describe('X login', () => {
  const setUp = (handler: (request: SeenRequest) => FakeReply, clientSecret: string | null = config.clientSecret) => {
    const { http, requests } = fakeHttp(handler);
    return { provider: createXOAuth({ ...config, clientSecret }, http, now), requests };
  };
  const tokens = { access_token: 'access', refresh_token: 'refresh-2', expires_in: 7200 };

  it('builds the authorize URL with %20 between scopes', () => {
    const url = setUp(() => ({})).provider.authorizeUrl({ state: 'st', codeChallenge: 'ch' });
    expect(url.startsWith('https://x.com/i/oauth2/authorize?')).toBe(true);
    expect(url).toContain('scope=tweet.read%20tweet.write%20users.read%20follows.read%20offline.access');
    expect(paramsOf(url)).toMatchObject({
      response_type: 'code',
      client_id: 'client',
      redirect_uri: config.redirectUri,
      state: 'st',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
    });
  });

  it('exchanges the code and reads the profile', async () => {
    const { provider, requests } = setUp(({ path }) =>
      path.endsWith('/oauth2/token')
        ? { body: tokens }
        : { body: { data: { id: '1000', username: 'Me', name: 'My Name' } } },
    );
    expect(await provider.connect(callback)).toEqual([
      {
        platform: 'x',
        platformAccountId: '1000',
        handle: 'me',
        displayName: 'My Name',
        tokens: { accessToken: 'access', refreshToken: 'refresh-2', expiresAt: '2026-06-01T14:00:00.000Z' },
      },
    ]);
    expect(requests[0]?.params).toEqual({
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: config.redirectUri,
      code_verifier: 'the-verifier',
    });
    expect(requests[0]?.headers?.['authorization']).toBe(
      `Basic ${btoa(`client:${encodeURIComponent('s3cret/+')}`)}`,
    );
  });

  it('identifies a public client in the body instead', async () => {
    const { provider, requests } = setUp(() => ({ body: tokens }), null);
    await provider.refresh({ accessToken: 'a', refreshToken: 'refresh-1', expiresAt: null });
    expect(requests[0]?.headers).not.toHaveProperty('authorization');
    expect(requests[0]?.params).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client',
    });
  });

  it('returns the new refresh token, or keeps the old one if none is sent', async () => {
    const old = { accessToken: 'a', refreshToken: 'refresh-1', expiresAt: null };
    expect((await setUp(() => ({ body: tokens })).provider.refresh(old)).refreshToken).toBe('refresh-2');
    const { access_token } = tokens;
    expect((await setUp(() => ({ body: { access_token } })).provider.refresh(old)).refreshToken).toBe('refresh-1');
  });
});

describe('Meta login', () => {
  it('exchanges for a long-lived token and lists Pages and Instagram accounts', async () => {
    const { http, requests } = fakeHttp(({ path, params }) => {
      if (path.endsWith('/me/accounts')) {
        return {
          body: {
            data: [
              { id: '1', name: 'Page One', username: 'PageOne', access_token: 'page-1', instagram_business_account: { id: '10', username: 'ig.one' } },
              { id: '2', name: 'Page Two', access_token: 'page-2' },
            ],
          },
        };
      }
      return params['grant_type'] === 'fb_exchange_token'
        ? { body: { access_token: 'long', expires_in: 5_184_000 } }
        : { body: { access_token: 'short', expires_in: 3600 } };
    });
    const accounts = await createMetaOAuth(config, http, now).connect(callback);
    expect(
      accounts.map((a) => [a.platform, a.platformAccountId, a.handle, a.displayName, a.tokens.accessToken]),
    ).toEqual([
      ['facebook', '1', 'pageone', 'Page One', 'page-1'],
      ['instagram', '10', 'ig.one', 'ig.one', 'page-1'],
      ['facebook', '2', '2', 'Page Two', 'page-2'],
    ]);
    expect(accounts.every((account) => account.tokens.expiresAt === null)).toBe(true);
    expect(requests[1]?.params).toMatchObject({ fb_exchange_token: 'short' });
    expect(requests[2]?.params).toMatchObject({ access_token: 'long' });
  });

  it('reports the 60-day expiry of a long-lived user token', async () => {
    const { http } = fakeHttp(() => ({ body: { access_token: 'long', expires_in: 5_184_000 } }));
    expect(await exchangeForLongLivedToken(config, http, 'short', now)).toEqual({
      accessToken: 'long',
      expiresAt: '2026-07-31T12:00:00.000Z',
    });
  });
});

describe('Threads login', () => {
  it('exchanges for a long-lived token and reads the id from the profile', async () => {
    const { http, requests } = fakeHttp(({ path }) => {
      if (path.endsWith('/oauth/access_token')) {
        return { body: { access_token: 'short', user_id: 17841405793187218 } };
      }
      if (path.endsWith('/me')) return { body: { id: '17841405793187218', username: 'me.th' } };
      return { body: { access_token: 'long', expires_in: 5_184_000 } };
    });
    const [account] = await createThreadsOAuth(config, http, now).connect(callback);
    expect(account).toMatchObject({
      platform: 'threads',
      platformAccountId: '17841405793187218',
      tokens: { accessToken: 'long', refreshToken: null, expiresAt: '2026-07-31T12:00:00.000Z' },
    });
    expect(requests.map(({ path }) => path)).toEqual([
      'graph.threads.com/oauth/access_token',
      'graph.threads.com/access_token',
      'graph.threads.com/v1.0/me',
    ]);
  });

  it('refreshes with the current token', async () => {
    const { http, requests } = fakeHttp(() => ({ body: { access_token: 'newer', expires_in: 60 } }));
    const tokens = await createThreadsOAuth(config, http, now).refresh({
      accessToken: 'long',
      refreshToken: null,
      expiresAt: null,
    });
    expect(tokens).toMatchObject({ accessToken: 'newer', expiresAt: '2026-06-01T12:01:00.000Z' });
    expect(requests[0]?.params).toEqual({ grant_type: 'th_refresh_token', access_token: 'long' });
  });
});

describe('login failures', () => {
  const connect = (handler: () => FakeReply) =>
    createXOAuth(config, fakeHttp(handler).http, now).connect(callback);

  it('tells a refusal from a temporary failure, and repeats nothing secret', async () => {
    const body = { error_description: 'bad the-code for s3cret' };
    const refused: unknown = await connect(() => ({ status: 400, body })).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(OAuthRejectedError);
    expect(String(refused)).not.toMatch(/the-code|s3cret/);

    for (const handler of [
      (): FakeReply => ({ status: 503 }),
      (): FakeReply => ({ status: 429 }),
      (): FakeReply => ({ body: { nothing: true } }),
      (): FakeReply => {
        throw new HttpNetworkError('api.x.com');
      },
    ]) {
      const error: unknown = await connect(handler).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(OAuthFailedError);
      expect(error).not.toBeInstanceOf(OAuthRejectedError);
    }
  });
});
