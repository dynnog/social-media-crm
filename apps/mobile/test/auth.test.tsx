import { MCP_META_CONSENT_VERSION, MCP_META_DISCLOSURE, resolvePlan, type BillingStatus } from '@social-crm/core/client';
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { Linking } from 'react-native';
import { apiError } from './fake-api';
import { button, openApp } from './open-app';

const SUPABASE = 'https://abc.supabase.co';
const EMAIL = 'ana@example.com';
/** As long as real ones, which do not fit into one entry of the secure storage. */
const LONG = 'x'.repeat(1_500);

let logins: { path: string; body: Record<string, unknown>; apiKey: string | null }[];
let answers: Record<string, () => Response>;
let tokens: number;

const sessionFor = (userId: string) => ({
  access_token: `access-${userId}-${(tokens += 1)}-${LONG}`,
  refresh_token: `refresh-${tokens}`,
  token_type: 'bearer',
  expires_in: 3_600,
  expires_at: Math.floor(Date.now() / 1_000) + 3_600,
  user: { id: userId, email: EMAIL, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' },
});
const trial: BillingStatus = {
  plan: resolvePlan({
    trialEndsAt: '2026-06-10T12:00:00.000Z',
    subscriptions: [],
    now: new Date('2026-06-01T12:00:00.000Z'),
  }),
  trialEndsAt: '2026-06-10T12:00:00.000Z',
  subscriptions: [],
  provider: 'stripe',
  portalAvailable: true,
};

const env = { ...process.env };
beforeEach(() => {
  process.env['EXPO_PUBLIC_AUTH_MODE'] = 'supabase';
  process.env['EXPO_PUBLIC_SUPABASE_URL'] = SUPABASE;
  process.env['EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY'] = 'sb_publishable_1';
  tokens = 0;
  logins = [];
  answers = {
    '/token': () => Response.json(sessionFor('ana')),
    '/logout': () => new Response(null, { status: 204 }),
  };
});
afterEach(async () => {
  // The session is kept outside of the screens, so the next test would start signed in.
  await jest.requireActual<typeof import('../src/lib/auth')>('../src/lib/auth').signOut();
  process.env = { ...env };
});

async function open(tab = '/') {
  const app = await openApp(tab);
  // What the fake API does. Its spy itself is about to do something else.
  const toApi = jest.mocked(globalThis.fetch).getMockImplementation();
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== SUPABASE) return toApi?.(input, init) ?? new Response();
    const path = url.pathname.replace('/auth/v1', '');
    logins.push({
      path: `${path}${url.search}`,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
      apiKey: new Headers(init?.headers).get('apikey'),
    });
    return answers[path]?.() ?? new Response('{}', { status: 404 });
  });
  app.api.intercept(/billing\/status$/, () => Response.json(trial));
  return app;
}
async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Email'), EMAIL);
  await user.type(screen.getByLabelText('Password'), 'correct horse');
  await user.press(await button('Sign in'));
}

it('asks for the Ura account first, and then sends the session with every request', async () => {
  const { api, user } = await open();
  expect(await screen.findByRole('header', { name: 'Sign in with your Ura account' })).toBeOnTheScreen();
  expect(api.requests).toEqual([]);
  expect(screen.getByLabelText('Password')).toHaveProp('secureTextEntry', true);

  await signIn(user);
  expect(await screen.findByText('Body of ig_owned')).toBeOnTheScreen();
  expect(logins[0]).toEqual({
    path: '/token?grant_type=password',
    body: expect.objectContaining({ email: EMAIL, password: 'correct horse' }) as object,
    apiKey: 'sb_publishable_1',
  });
  expect(api.requests.length).toBeGreaterThan(0);
  for (const { headers } of api.requests) {
    expect(headers.get('authorization')).toBe(`Bearer access-ana-1-${LONG}`);
  }
});

it('keeps the session in the secure storage of this device, and nowhere else', async () => {
  const { user } = await open();
  await signIn(user);
  await screen.findByText('Body of ig_owned');
  const calls = jest.mocked(SecureStore.setItemAsync).mock.calls;
  expect(calls.map(([, value]) => value).join('')).toContain('refresh-1');
  for (const [key, value, options] of calls) {
    expect(key).toMatch(/^[\w.-]+$/);
    expect(value.length).toBeLessThanOrEqual(1_800);
    expect(options).toEqual({ keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    expect(value).not.toContain('correct horse');
  }
});

it('says why nobody could sign in', async () => {
  const { user } = await open();
  answers['/token'] = () =>
    Response.json(
      { code: 'invalid_credentials', msg: 'x' },
      { status: 400, headers: { 'x-supabase-api-version': '2024-01-01' } },
    );
  await signIn(user);
  expect(await screen.findByText('The email address or the password is wrong.')).toBeOnTheScreen();
});

it('shows the plan and leads nowhere to pay for one', async () => {
  const openUrl = jest.spyOn(Linking, 'openURL');
  const { user } = await open('/settings');
  await signIn(user);
  expect(await screen.findByText('Creator trial, 9 days left')).toBeOnTheScreen();
  expect(screen.getByText(/Your trial ends on Jun 10, 2026/)).toBeOnTheScreen();
  expect(screen.getByText('• 5 connected accounts')).toBeOnTheScreen();
  expect(screen.getByText('Manage billing on the web.')).toBeOnTheScreen();
  // Neither a link nor a button, nor the address or a price.
  const names = [...screen.getAllByRole('button'), ...screen.queryAllByRole('link')].map((element) =>
    String(element.props['accessibilityLabel']),
  );
  expect(names.filter((name) => /upgrade|billing|plan|pack|pay|checkout|get creator/i.test(name))).toEqual([]);
  expect(screen.queryByText(/stripe|https?:|\$\d+ a month/i)).not.toBeOnTheScreen();
  expect(openUrl).not.toHaveBeenCalled();
  // The token of a personal installation has no use here.
  expect(screen.queryByLabelText('Mobile API token')).not.toBeOnTheScreen();
});

it('signs out on this phone only, and shows the next user nothing of the one before', async () => {
  const { api, user } = await open('/settings');
  await signIn(user);
  await screen.findByText('Creator trial, 9 days left');
  await user.press(await button('Sign out'));
  expect(await screen.findByRole('header', { name: 'Sign in with your Ura account' })).toBeOnTheScreen();
  expect(logins.at(-1)?.path).toBe('/logout?scope=local');
  expect(await SecureStore.getItemAsync('ura-session')).toBeNull();

  answers['/token'] = () => Response.json(sessionFor('ben'));
  api.intercept(/billing\/status$/, () => new Promise<Response>(() => {}));
  await signIn(user);
  // Whoever comes next starts at the beginning.
  await screen.findByText('Body of ig_owned');
  await user.press(await button(/^Settings, tab/));
  expect(await screen.findByText(`Signed in as ${EMAIL}`)).toBeOnTheScreen();
  expect(screen.queryByText('Creator trial, 9 days left')).not.toBeOnTheScreen();
});

it('renews the session once if the API refuses it, and else asks to sign in again', async () => {
  const { api, user } = await open('/settings');
  await signIn(user);
  const agree = await button(/^I agree/);
  const refuse = () => apiError(401, 'UNAUTHENTICATED', 'Your session has expired.');
  let refusals = 0;
  const restore = api.intercept(/consent$/, () => {
    refusals += 1;
    restore();
    return refuse();
  });
  await user.press(agree);
  expect(await screen.findByText(/^Shared since/)).toBeOnTheScreen();
  expect(refusals).toBe(1);
  expect(api.to(/consent$/).at(-1)?.headers.get('authorization')).toContain('access-ana-2');

  api.intercept(/consent$/, refuse);
  answers['/token'] = () => Response.json({ code: 'refresh_token_not_found', msg: 'x' }, { status: 400 });
  await user.press(await button('Stop sharing'));
  expect(await screen.findByRole('header', { name: 'Sign in with your Ura account' })).toBeOnTheScreen();
});

describe('on a personal installation', () => {
  beforeEach(() => {
    delete process.env['EXPO_PUBLIC_AUTH_MODE'];
  });

  it('nothing asks for a login, and there is no plan', async () => {
    const { api } = await openApp('/settings');
    expect(await screen.findByLabelText('Mobile API token')).toBeOnTheScreen();
    expect(screen.queryByText(/Ura account/)).not.toBeOnTheScreen();
    await waitFor(() => expect(api.to(/billing\/status$/)).toHaveLength(1));
    expect(screen.queryByText('Your plan')).not.toBeOnTheScreen();
    for (const { headers } of api.requests) expect(headers.has('authorization')).toBe(false);
  });

  it('sharing data from Meta is agreed to after reading what that means, and can be undone', async () => {
    const { api, user } = await openApp('/settings');
    expect(await screen.findByText('Not shared')).toBeOnTheScreen();
    expect(screen.getByText(MCP_META_DISCLOSURE.summary)).toBeOnTheScreen();
    for (const line of MCP_META_DISCLOSURE.details) expect(screen.getByText(`• ${line}`)).toBeOnTheScreen();
    await user.press(await button(/^I agree/));
    expect(await screen.findByText(/^Shared since/)).toBeOnTheScreen();
    expect(api.to(/consent$/).at(-1)?.body).toEqual({ granted: true, version: MCP_META_CONSENT_VERSION });
    await user.press(await button('Stop sharing'));
    expect(await screen.findByText('Not shared')).toBeOnTheScreen();
    expect(api.to(/consent$/).at(-1)?.body).toEqual({ granted: false });
  });
});
