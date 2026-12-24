import {
  ApiError,
  checkConnection,
  completeFollowUp,
  fetchComments,
  fetchContact,
  fetchContacts,
  fetchFeed,
  recordInteraction,
  sendReply,
  syncNow,
  triagePost,
  updateContact,
} from '../src/lib/api-client';
import {
  DEFAULT_BASE_URL,
  getSettings,
  loadSettings,
  normalizeBaseUrl,
  saveConnection,
} from '../src/lib/settings';
import * as SecureStore from 'expo-secure-store';
import { apiError, makeAccount, makeComment, makePost } from './fake-api';

const TOKEN = 'test-phone-0123456789-abcdefghijklm';
const post = makePost(makeAccount('x', 'me'), 'one', 'owned');
const reply = { connectedAccountId: post.connectedAccountId, parentCommentId: null, body: 'Hi' };

let fetchMock: jest.SpyInstance<ReturnType<typeof fetch>, Parameters<typeof fetch>>;
const respondWith = (...responses: (() => Response | Promise<Response>)[]) =>
  responses.forEach((respond) => fetchMock.mockImplementationOnce(async () => respond()));
const lastRequest = () => {
  const [url, init] = fetchMock.mock.lastCall ?? [];
  return { url: String(url), init, headers: new Headers(init?.headers) };
};
const failure = async (request: Promise<unknown>): Promise<ApiError> => {
  const error = await request.then(() => null, (reason: unknown) => reason);
  if (!(error instanceof ApiError)) throw new Error('Expected an ApiError');
  return error;
};

beforeEach(async () => {
  fetchMock = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('No network in tests'));
  await saveConnection({ baseUrl: DEFAULT_BASE_URL, token: null });
});

describe('the address of the API', () => {
  it.each([
    ['', DEFAULT_BASE_URL],
    ['http://192.168.1.20:4000', 'http://192.168.1.20:4000'],
    [' http://192.168.1.20:4000/ ', 'http://192.168.1.20:4000'],
    ['192.168.1.20:4000', 'http://192.168.1.20:4000'],
    ['My-PC.local:4000', 'http://my-pc.local:4000'],
    ['https://crm.example.com', 'https://crm.example.com'],
    ['HTTPS://crm.example.com:443/', 'https://crm.example.com'],
  ])('%j becomes %s', (text, address) => expect(normalizeBaseUrl(text)).toBe(address));

  it.each([
    'http://192.168.1.20:4000/api',
    'ftp://192.168.1.20',
    'javascript:alert(1)',
    'javascript://a/%0aalert(1)',
    'http://me:secret@192.168.1.20:4000',
    'http://a?b=c',
    'http://a#b',
    'http://a b',
    'http://',
    'a:99999',
  ])('refuses %j', (text) => expect(normalizeBaseUrl(text)).toBeNull());
});

describe('requests', () => {
  it('go to the chosen address, with the token only if there is one', async () => {
    respondWith(() => apiError(500, 'INTERNAL', 'Down'));
    await failure(fetchFeed({ needsReply: true, sinceDays: 3, platform: null }, 10, null));
    expect(lastRequest().url).toBe(`${DEFAULT_BASE_URL}/api/feed?needsReply=true&sinceDays=3&limit=10`);
    expect(lastRequest().headers.has('authorization')).toBe(false);

    await saveConnection({ baseUrl: 'http://192.168.1.20:4000', token: TOKEN });
    const filters = { search: 'a&b c', followUpDue: null, pipelineTrack: null };
    await failure(fetchContacts(filters, 25, null));
    expect(lastRequest().url).toBe('http://192.168.1.20:4000/api/contacts?q=a%26b%20c&limit=25');
    expect(lastRequest().headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    // It would end up in logs there.
    expect(lastRequest().url).not.toContain(TOKEN);
  });

  it.each([
    ['posts', '/comments?limit=100', (id: string) => fetchComments(id, null)],
    ['posts', '/triage', (id: string) => triagePost(id)],
    ['posts', '/replies', (id: string) => sendReply(id, reply, 'key')],
    ['contacts', '', (id: string) => fetchContact(id)],
    ['contacts', '', (id: string) => updateContact(id, {})],
    ['contacts', '/interactions', (id: string) => recordInteraction(id)],
    ['contacts', '/follow-up/complete', (id: string) => completeFollowUp(id)],
  ])('never let an id change the path: /api/%s/…%s', async (resource, action, send) => {
    respondWith(() => apiError(404, 'NOT_FOUND', 'None'));
    await failure(send('../a?b#c/é'));
    expect(lastRequest().url).toBe(
      `${DEFAULT_BASE_URL}/api/${resource}/..%2Fa%3Fb%23c%2F%C3%A9${action}`,
    );
  });

  it('check the connection with the health route and the mode', async () => {
    const capabilities = {
      adapterMode: 'live',
      aiProvider: 'mock',
      aiConfigured: false,
      briefingScheduleEnabled: false,
      oauthEnabled: { meta: false, threads: false, x: true },
    };
    respondWith(() => Response.json({ status: 'ok' }), () => Response.json(capabilities));
    expect(await checkConnection()).toEqual(capabilities);
    expect(fetchMock.mock.calls.map(([url]) => String(url).replace(DEFAULT_BASE_URL, ''))).toEqual([
      '/health',
      '/api/config/capabilities',
    ]);
    respondWith(() => apiError(401, 'TOKEN_REQUIRED', 'Other devices need the token.'));
    expect(await failure(checkConnection())).toMatchObject({ code: 'TOKEN_REQUIRED', status: 401 });
  });

  it('explain what went wrong', async () => {
    const down = await failure(syncNow());
    expect(down).toMatchObject({ code: 'UNREACHABLE', status: null, isOutage: true });
    expect(down.message).toContain(DEFAULT_BASE_URL);
    respondWith(() => new Response('<html>', { status: 502 }));
    expect(await failure(syncNow())).toMatchObject({ code: 'UNKNOWN', status: 502, isOutage: true });
    respondWith(() => Response.json({ hello: 'world' }));
    expect(await failure(syncNow())).toMatchObject({ code: 'BAD_RESPONSE', isOutage: false });
  });

  it('give up in time, and at once if they are no longer needed', async () => {
    const untilAborted = (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
      });
    fetchMock.mockImplementation(untilAborted);
    const controller = new AbortController();
    const cancelled = fetchFeed({}, 10, null, controller.signal);
    controller.abort();
    await expect(cancelled).rejects.toThrow('Aborted');
    expect(await cancelled.catch((error: unknown) => error)).not.toBeInstanceOf(ApiError);

    jest.useFakeTimers();
    const slow = failure(fetchFeed({}, 10, null));
    await jest.advanceTimersByTimeAsync(15_000);
    expect(await slow).toMatchObject({ code: 'UNREACHABLE' });
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });
});

describe('replies', () => {
  it('carry the key that identifies them', async () => {
    const sent = makeComment(post, 'mine', { isOwn: true, body: 'Hi' });
    respondWith(() => Response.json(sent, { status: 201 }));
    expect(await sendReply(post.id, reply, 'key-1')).toEqual(sent);
    const { url, init, headers } = lastRequest();
    expect(url).toBe(`${DEFAULT_BASE_URL}/api/posts/${post.id}/replies`);
    expect(init?.method).toBe('POST');
    expect(headers.get('idempotency-key')).toBe('key-1');
    expect(headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual(reply);
  });

  it('are never repeated by themselves when nobody knows whether they were posted', async () => {
    respondWith(() => apiError(409, 'REPLY_OUTCOME_UNKNOWN', 'Unclear'));
    expect(await failure(sendReply(post.id, reply, 'key-1'))).toMatchObject({
      code: 'REPLY_OUTCOME_UNKNOWN',
      status: 409,
      isOutage: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('stored settings', () => {
  it('come back after a restart, the token from secure storage only', async () => {
    await saveConnection({ baseUrl: 'http://192.168.1.20:4000', token: TOKEN });
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith('mobile-api-token', TOKEN, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    await loadSettings();
    expect(getSettings()).toMatchObject({ baseUrl: 'http://192.168.1.20:4000', token: TOKEN });
    await saveConnection({ baseUrl: DEFAULT_BASE_URL, token: null });
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('mobile-api-token', expect.anything());
  });

  it('are only kept in memory if the phone cannot store them securely', async () => {
    jest.mocked(SecureStore.setItemAsync).mockRejectedValue(new Error('No keystore'));
    expect(await saveConnection({ baseUrl: DEFAULT_BASE_URL, token: TOKEN })).toBe(false);
    expect(getSettings().token).toBe(TOKEN);
    jest.mocked(SecureStore.getItemAsync).mockRejectedValue(new Error('No keystore'));
    await loadSettings();
    expect(getSettings()).toEqual({
      baseUrl: DEFAULT_BASE_URL,
      token: null,
      notificationsEnabled: false,
    });
  });
});
