import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiError, installFakeApi, makeAccount, makeBilling, makePost } from './fake-api';

vi.mock('next/navigation', () => ({ usePathname: () => '/' }));

const SUPABASE = 'https://abc.supabase.co';
const EMAIL = 'ana@example.com';
const live = {
  adapterMode: 'live',
  aiProvider: 'mock',
  aiConfigured: false,
  briefingScheduleEnabled: false,
  oauthEnabled: { meta: true, threads: false, x: true },
} as const;

interface Login {
  method: string;
  path: string;
  body: Record<string, unknown>;
  headers: Headers;
}
let logins: Login[];
/** What Supabase says next, by path. */
let answers: Record<string, () => Response>;
let tokens: number;

const sessionFor = (userId: string, lifetime = 3_600) => ({
  access_token: `access-${userId}-${(tokens += 1)}`,
  refresh_token: `refresh-${tokens}`,
  token_type: 'bearer',
  expires_in: lifetime,
  expires_at: Math.floor(Date.now() / 1_000) + lifetime,
  user: { id: userId, email: EMAIL, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' },
});

beforeEach(() => {
  // The client is made once for each page, and every test is a new page.
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  tokens = 0;
  logins = [];
  answers = {
    '/token': () => Response.json(sessionFor('ana')),
    '/settings': () => Response.json({ external: { google: false } }),
    '/logout': () => new Response(null, { status: 204 }),
  };
  vi.stubEnv('NEXT_PUBLIC_AUTH_MODE', 'supabase');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', `${SUPABASE}/`);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_1');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** The whole app, with the API and Supabase behind the same `fetch`. */
async function openApp(options: Partial<Parameters<typeof installFakeApi>[0]> = {}, page: 'feed' | 'settings' | 'connect' = 'feed') {
  const account = makeAccount('instagram', 'insta');
  const api = installFakeApi({
    accounts: [account],
    posts: [makePost(account, 'p1', 'owned')],
    billing: makeBilling(9),
    ...options,
  });
  const toApi = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.origin !== SUPABASE) return toApi(url.href, init);
    const path = url.pathname.replace('/auth/v1', '');
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    logins.push({ method: init.method ?? 'GET', path: `${path}${url.search}`, body, headers: new Headers(init.headers) });
    return answers[path]?.() ?? new Response('{}', { status: 404 });
  });
  const { AppShell } = await import('../src/components/app-shell');
  const { FeedScreen } = await import('../src/components/feed-screen');
  const { SettingsScreen } = await import('../src/components/settings/settings-screen');
  const { ConnectScreen } = await import('../src/components/connect-screen');
  const pages = { feed: <FeedScreen />, settings: <SettingsScreen />, connect: <ConnectScreen /> };
  const view = render(<AppShell>{pages[page]}</AppShell>);
  return { api, user: userEvent.setup(), ...view };
}

async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Email'), EMAIL);
  await user.type(screen.getByLabelText('Password'), 'correct horse');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('signing in with an Ura account', () => {
  it('comes before everything else, and then goes along with every request', async () => {
    const { api, user } = await openApp();
    expect(await screen.findByRole('heading', { name: 'Sign in with your Ura account' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(api.requests).toEqual([]);

    await signIn(user);
    expect(await screen.findByText('Body of p1')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    const login = logins.find(({ path }) => path.startsWith('/token'));
    expect(login).toMatchObject({ path: '/token?grant_type=password', body: { email: EMAIL, password: 'correct horse' } });
    expect(login?.headers.get('apikey')).toBe('sb_publishable_1');
    expect(api.requests.length).toBeGreaterThan(2);
    for (const { headers } of api.requests) expect(headers.get('authorization')).toBe('Bearer access-ana-1');
  });

  it('is remembered the next time', async () => {
    const { user, unmount } = await openApp();
    await signIn(user);
    await screen.findByText('Body of p1');
    unmount();
    vi.resetModules();
    await openApp();
    expect(await screen.findByText('Body of p1')).toBeInTheDocument();
  });

  it.each([
    [400, { code: 'invalid_credentials', msg: 'Invalid login credentials' }, /address or the password is wrong/],
    [400, { code: 'email_not_confirmed', msg: 'x' }, /Confirm your email address first/],
    [429, { code: 'over_request_rate_limit', msg: 'x' }, /Too many tries/],
    [503, { msg: 'x' }, /Can't reach the Ura login/],
  ])('explains a %s', async (status, body, message) => {
    const { api, user } = await openApp();
    answers['/token'] = () =>
      Response.json(body, { status, headers: { 'x-supabase-api-version': '2024-01-01' } });
    await signIn(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
    expect(api.requests).toEqual([]);
  });

  it('offers Google only if it is turned on in Supabase', async () => {
    await openApp();
    await waitFor(() => expect(logins.some(({ path }) => path === '/settings')).toBe(true));
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).not.toBeInTheDocument();
  });

  it('leaves for Google, and comes back here', async () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    answers['/settings'] = () => Response.json({ external: { google: true } });
    const { user } = await openApp();
    await user.click(await screen.findByRole('button', { name: 'Continue with Google' }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    const url = new URL(String(assign.mock.calls[0]?.[0]));
    expect(url.href).toContain(`${SUPABASE}/auth/v1/authorize`);
    expect(url.searchParams.get('provider')).toBe('google');
    expect(url.searchParams.get('redirect_to')).toBe(window.location.origin);
    expect(url.searchParams.get('code_challenge')).toBeTruthy();
  });

  it('says that a link in an email has expired', async () => {
    window.history.replaceState(null, '', '/#error=access_denied&error_code=otp_expired');
    await openApp();
    expect(await screen.findByRole('alert')).toHaveTextContent(/link has expired/);
  });

  it('says what is missing in the settings', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    await openApp();
    expect(await screen.findByRole('alert')).toHaveTextContent(/NEXT_PUBLIC_SUPABASE_URL/);
  });
});

describe('a new Ura account', () => {
  it('has to be confirmed by email first, if Supabase wants that', async () => {
    answers['/signup'] = () => Response.json({ id: 'ana', email: EMAIL, aud: '', app_metadata: {}, user_metadata: {}, created_at: '', identities: [] });
    const { user } = await openApp();
    await user.click(await screen.findByRole('button', { name: 'Create an account' }));
    expect(screen.getByText(/14 days of Creator, without a card/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Email'), EMAIL);
    await user.type(screen.getByLabelText('Password'), 'correct horse');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument();
    const signup = logins.find(({ path }) => path.startsWith('/signup'));
    expect(new URLSearchParams(signup?.path.split('?')[1]).get('redirect_to')).toBe(window.location.origin);
    await user.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(screen.getByRole('heading', { name: 'Sign in with your Ura account' })).toBeInTheDocument();
  });
});

describe('a session', () => {
  it('ends here when signing out, but not in other Ura apps', async () => {
    const { user } = await openApp({}, 'settings');
    await signIn(user);
    expect(await screen.findByText(EMAIL)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in with your Ura account' })).toBeInTheDocument();
    expect(logins.some(({ path }) => path === '/logout?scope=local')).toBe(true);
    expect(JSON.stringify({ ...localStorage })).not.toContain('refresh-');
  });

  it('shows the next user nothing that was loaded for the one before', async () => {
    const { api, user } = await openApp({}, 'settings');
    await signIn(user);
    expect(await screen.findByText('Creator trial, 9 days left')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    answers['/token'] = () => Response.json(sessionFor('ben'));
    api.intercept(/billing\/status/, () => new Promise<Response>(() => {}));
    await signIn(user);
    expect(await screen.findByRole('status', { name: 'Loading your plan' })).toBeInTheDocument();
    expect(screen.queryByText('Creator trial, 9 days left')).not.toBeInTheDocument();
  });

  it('is renewed once if the API refuses it, without losing the request', async () => {
    const { api, user } = await openApp({}, 'settings');
    await signIn(user);
    await screen.findByRole('button', { name: /^I agree/ });
    let refusals = 0;
    const restore = api.intercept(/consent/, () => {
      refusals += 1;
      restore();
      return apiError(401, 'UNAUTHENTICATED', 'Your session has expired.');
    });
    await user.click(screen.getByRole('button', { name: /^I agree/ }));
    expect(await screen.findByText(/^Shared since/)).toBeInTheDocument();
    expect(refusals).toBe(1);
    expect(logins.some(({ path }) => path === '/token?grant_type=refresh_token')).toBe(true);
    expect(api.requests.at(-1)?.headers.get('authorization')).toBe('Bearer access-ana-2');
  });

  it('leads back to signing in if it cannot be renewed', async () => {
    const { api, user } = await openApp({}, 'settings');
    await signIn(user);
    await screen.findByRole('button', { name: /^I agree/ });
    api.intercept(/consent/, () => apiError(401, 'UNAUTHENTICATED', 'Your session has expired.'));
    answers['/token'] = () => Response.json({ code: 'refresh_token_not_found', msg: 'x' }, { status: 400 });
    await user.click(screen.getByRole('button', { name: /^I agree/ }));
    expect(await screen.findByRole('heading', { name: 'Sign in with your Ura account' })).toBeInTheDocument();
  });
});

describe('connecting an account while signed in', () => {
  it('asks the API for the way, because a link cannot say who is asking', async () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const { api, user } = await openApp({ capabilities: live });
    await signIn(user);
    const connect = await screen.findByRole('button', { name: /^Connect Meta/ });
    expect(screen.queryByRole('link', { name: /^Connect/ })).not.toBeInTheDocument();
    api.intercept(/oauth\/meta\/start/, () => Response.json({ url: 'https://facebook.com/dialog?state=1' }));
    await user.click(connect);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://facebook.com/dialog?state=1'));

    api.intercept(/oauth\/x\/start/, () => apiError(403, 'PLAN_LIMIT_REACHED', 'X is not part of your plan.'));
    await user.click(screen.getByRole('button', { name: 'Connect X' }));
    expect(await screen.findByText(/X is not part of your plan/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '/settings');
  });

  it('finishes what the platform sent back, once, and leaves no code behind', async () => {
    const { user, unmount } = await openApp();
    await signIn(user);
    await screen.findByText('Body of p1');
    unmount();
    vi.resetModules();
    window.history.replaceState(null, '', '/connect#platform=x&oauth_code=the-code&oauth_state=the-state');
    const { api } = await openApp({}, 'connect');
    api.intercept(/oauth\/x\/complete/, () => Response.json({ connectedAccountIds: ['1'], leftOut: 2 }));
    expect(await screen.findByText('Account connected')).toBeInTheDocument();
    expect(screen.getByText(/no room for 2 more/)).toBeInTheDocument();
    expect(api.to(/complete/).map(({ body }) => body)).toEqual([{ code: 'the-code', state: 'the-state' }]);
    expect(window.location.hash).toBe('');
  });
});

it('changes nothing on a personal installation', async () => {
  vi.stubEnv('NEXT_PUBLIC_AUTH_MODE', '');
  const { api } = await openApp({ capabilities: live });
  expect(await screen.findByText('Body of p1')).toBeInTheDocument();
  expect(screen.queryByText(/Ura account/)).not.toBeInTheDocument();
  expect(logins).toEqual([]);
  for (const { headers } of api.requests) expect(headers.has('authorization')).toBe(false);
  expect(await screen.findByRole('link', { name: /^Connect Meta/ })).toHaveAttribute(
    'href',
    'http://localhost:4000/api/oauth/meta/start',
  );
});
