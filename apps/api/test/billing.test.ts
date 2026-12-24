import {
  billingStatusSchema,
  MockAiProvider,
  stableId,
  type BillingStatus,
  type PaidPlan,
} from '@social-crm/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockBillingProvider } from '../src/billing/mock.provider.js';
import { createSupabaseVerifier } from '../src/auth/supabase-jwt.js';
import {
  DAY_MS,
  fakeFetch,
  NOW,
  PROJECT,
  startSaas,
  stripeEvent,
  WEB,
  type FakeSubscription,
  type Saas,
  type SignedIn,
} from './support/saas.js';

const ANA = '00000000-0000-4000-8000-00000000000a';
const BEN = '00000000-0000-4000-8000-00000000000b';
const PAGES = { successUrl: `${WEB}/settings?billing=done`, cancelUrl: `${WEB}/settings` };
const after = (days: number) => new Date(NOW.getTime() + days * DAY_MS);

let saas: Saas;
let ana: SignedIn;
beforeEach(async () => {
  saas = await startSaas();
  ana = saas.as(ANA);
  // Their trial begins now, whenever the first request is.
  await ana.userId();
});
afterEach(async () => {
  await saas.close();
  expect(saas.logged()).not.toMatch(/sk_test|whsec_|cus_SECRET|@example\.com/);
});

const status = async (user = ana): Promise<BillingStatus> => {
  const response = await user.send('GET', '/api/billing/status');
  expect(response.statusCode).toBe(200);
  return billingStatusSchema.parse(response.json());
};
const tier = async (user = ana) => (await status(user)).plan?.tier;

const deliver = ({ payload, signature }: { payload: string; signature?: string | undefined }) =>
  saas.app.inject({
    method: 'POST',
    url: '/api/webhooks/stripe',
    payload,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(signature !== undefined && { 'stripe-signature': signature }),
    },
    remoteAddress: '54.187.174.169',
  });
/** Changes a subscription at Stripe, and has it tell us. */
async function subscribe(change: Partial<FakeSubscription> = {}, type = 'customer.subscription.updated') {
  const item = {
    id: 'sub_1',
    status: 'active',
    prices: ['price_creator'],
    userId: await ana.userId(),
    ...change,
  };
  saas.stripe.subscriptions.set(item.id, item);
  const response = await deliver(stripeEvent(type, { id: item.id }));
  expect(response.statusCode).toBe(200);
}
const lastForm = async () => new URLSearchParams(await saas.stripe.requests.at(-1)?.text());

describe('what a user has', () => {
  it('starts with a trial of Creator and falls back to Free', async () => {
    expect(await status()).toMatchObject({
      plan: { tier: 'creator', source: 'trial', trialDaysLeft: 14, entitlements: { xAccounts: 0 } },
      subscriptions: [],
      provider: 'stripe',
      portalAvailable: false,
    });
    saas.setNow(after(14));
    expect((await status()).plan).toMatchObject({ tier: 'free', source: 'free', trialDaysLeft: 0 });
  });

  it('follows the subscription through its whole life', async () => {
    saas.setNow(after(20));
    expect(await tier()).toBe('free');
    await subscribe({}, 'customer.subscription.created');
    expect(await status()).toMatchObject({
      plan: { tier: 'creator', source: 'subscription' },
      subscriptions: [{ plan: 'creator', interval: 'month', status: 'active', cancelsAt: null }],
      portalAvailable: true,
    });
    await subscribe({ prices: ['price_business', 'price_x'] });
    expect((await status()).plan).toMatchObject({
      tier: 'business',
      addOns: { x_pack: 1, extra_whatsapp: 0 },
      entitlements: { xAccounts: 2, connectedAccounts: 11 },
    });
    // The card does not work, which Stripe tries to sort out first.
    await subscribe({ prices: ['price_business'], status: 'past_due' }, 'customer.subscription.updated');
    expect(await status()).toMatchObject({
      plan: { tier: 'business' },
      subscriptions: [{ status: 'past_due' }],
    });
    const cancelAt = Math.floor(after(40).getTime() / 1_000);
    await subscribe({ prices: ['price_business'], cancelAt });
    expect((await status()).subscriptions[0]?.cancelsAt).toBe(after(40).toISOString());
    await subscribe({ prices: ['price_business'], status: 'canceled' }, 'customer.subscription.deleted');
    expect(await status()).toMatchObject({ plan: { tier: 'free' }, subscriptions: [], portalAvailable: true });
  });

  it('adds up what was bought separately', async () => {
    await subscribe({ prices: ['price_creator_year'] });
    await subscribe({ id: 'sub_2', prices: ['price_x'] });
    expect(await status()).toMatchObject({
      plan: { tier: 'creator', entitlements: { xAccounts: 1, xSpendCentsPerAccount: 500 } },
      subscriptions: [{}, {}],
    });
  });

  it('keeps a plan that was bought for an earlier price', async () => {
    saas.setNow(after(20));
    await subscribe({ prices: ['price_creator_2025'] });
    expect(await tier()).toBe('creator');
  });
});

describe('buying', () => {
  const checkout = (payload: object) => ana.send('POST', '/api/billing/checkout', { ...PAGES, ...payload });

  it('sells add-ons alone from the day a plan is paid for, also during the trial', async () => {
    await subscribe();
    expect((await checkout({ interval: 'month', addOns: { x_pack: 1 } })).statusCode).toBe(200);
    const form = await lastForm();
    expect(form.get('line_items[0][price]')).toBe('price_x');
    expect(form.has('line_items[1][price]')).toBe(false);
  });

  it('sends the user to Stripe, with everything needed to know them again', async () => {
    const response = await checkout({ plan: 'creator', addOns: { x_pack: 1 } });
    expect(response.json()).toEqual({ url: 'https://checkout.stripe.com/c/cs_1' });
    expect(Object.fromEntries(await lastForm())).toEqual({
      mode: 'subscription',
      'line_items[0][price]': 'price_creator',
      'line_items[0][quantity]': '1',
      'line_items[1][price]': 'price_x',
      'line_items[1][quantity]': '1',
      client_reference_id: await ana.userId(),
      customer_email: '000a@example.com',
      'metadata[app]': 'social_crm',
      'metadata[user_id]': await ana.userId(),
      'subscription_data[metadata][app]': 'social_crm',
      'subscription_data[metadata][user_id]': await ana.userId(),
      success_url: PAGES.successUrl,
      cancel_url: PAGES.cancelUrl,
    });
    // Going there is not paying.
    expect((await status()).plan?.source).toBe('trial');
  });

  it.each([
    [{ plan: 'business', interval: 'year' }, 'price_business_year'],
    [{ plan: 'business', addOns: { extra_whatsapp: 2 } }, 'price_business'],
    // During the trial, X can be bought together with a plan.
    [{ plan: 'creator', interval: 'month', addOns: { x_pack: 1 } }, 'price_creator'],
  ])('sells %j', async (payload, price) => {
    expect((await checkout(payload)).statusCode).toBe(200);
    expect((await lastForm()).get('line_items[0][price]')).toBe(price);
  });

  it.each([
    [{}, /plan or an add-on/],
    [{ addOns: { x_pack: 0 } }, /plan or an add-on/],
    [{ plan: 'free' }, /plan/],
    [{ plan: 'creator', addOns: { x_pack: -1 } }, /x_pack/],
    [{ plan: 'creator', addOns: { extra_whatsapp: 1 } }, /need the Business plan/],
    [{ plan: 'creator', interval: 'year', addOns: { x_pack: 1 } }, /paid by the month/],
  ])('does not sell %j', async (payload, message) => {
    const response = await checkout(payload);
    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: { message: string } }>().error.message).toMatch(message);
    expect(saas.stripe.requests).toEqual([]);
  });

  it('needs a paid plan for add-ons, and sells no second plan', async () => {
    const addX = () => checkout({ interval: 'month', addOns: { x_pack: 1 } });
    const expectRefusal = async (source: 'trial' | 'free') => {
      expect((await status()).plan?.source).toBe(source);
      const refused = await addX();
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toMatchObject({
        error: { code: 'VALIDATION_FAILED', message: 'Add-ons need a paid Creator or Business plan' },
      });
      expect(saas.stripe.requests.filter(({ method }) => method === 'POST')).toEqual([]);
    };
    await expectRefusal('trial');
    // Nor after a plan that was cancelled, even if an add-on is still paid for.
    await subscribe({ status: 'canceled' });
    await subscribe({ id: 'sub_2', prices: ['price_x'] });
    await expectRefusal('trial');
    saas.setNow(after(20));
    await expectRefusal('free');
    await subscribe();
    expect((await checkout({ plan: 'business' })).statusCode).toBe(409);
    expect((await checkout({ addOns: { x_pack: 1 } })).statusCode).toBe(200);
    // The same customer as before, so that everything is in one place.
    const form = await lastForm();
    expect(form.get('customer')).toBe('cus_sub_1');
    expect(form.has('customer_email')).toBe(false);
  });

  it.each([
    'https://evil.example/settings',
    'https://app.example.com.evil.example/',
    'https://app.example.com@evil.example/',
    'https://user@app.example.com/',
    'http://app.example.com/',
    'https://app.example.com:8443/',
    'javascript:alert(1)',
    '//evil.example',
    '/settings',
  ])('never returns to %s', async (url) => {
    await subscribe();
    const [bought, cancelled, managed] = await Promise.all([
      checkout({ addOns: { x_pack: 1 }, successUrl: url }),
      checkout({ addOns: { x_pack: 1 }, cancelUrl: url }),
      ana.send('POST', '/api/billing/portal', { returnUrl: url }),
    ]);
    for (const response of [bought, cancelled, managed]) expect(response?.statusCode).toBe(400);
    expect(saas.stripe.requests.filter(({ method }) => method === 'POST')).toEqual([]);
  });

  it('opens the portal for those who have bought something', async () => {
    const open = (user: SignedIn) => user.send('POST', '/api/billing/portal', { returnUrl: PAGES.cancelUrl });
    expect((await open(ana)).statusCode).toBe(409);
    await subscribe();
    expect((await open(ana)).json()).toEqual({ url: 'https://billing.stripe.com/p/bps_1' });
    expect((await lastForm()).get('customer')).toBe('cus_sub_1');
    expect((await open(saas.as(BEN))).statusCode).toBe(409);
  });

  it('says that Stripe is down, and nothing that Stripe said', async () => {
    saas.stripe.setOutage(true);
    const response = await checkout({ plan: 'creator' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: 'BILLING_UNAVAILABLE' } });
    expect(response.body).not.toContain('cus_SECRET');
  });
});

describe('messages from Stripe', () => {
  it('count only with its signature, for exactly those bytes', async () => {
    saas.stripe.subscriptions.set('sub_1', {
      id: 'sub_1',
      status: 'active',
      prices: ['price_business'],
      userId: await ana.userId(),
    });
    const { payload, signature } = stripeEvent('customer.subscription.created', { id: 'sub_1' });
    for (const message of [
      { payload },
      { payload, signature: '' },
      { payload, signature: 't=1,v1=abc' },
      { payload: payload.replace('sub_1', 'sub_2'), signature },
      { payload: ` ${payload}`, signature },
      { payload: '', signature },
      { payload: 'not json', signature },
    ]) {
      const response = await deliver(message);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'INVALID_SIGNATURE' } });
    }
    expect((await status()).plan?.source).toBe('trial');
    expect((await deliver({ payload, signature })).statusCode).toBe(200);
    expect(await tier()).toBe('business');
  });

  it('that are old do not count, so that nobody can send one again later', async () => {
    const old = Math.floor(Date.now() / 1_000) - 3_600;
    const { payload, signature } = stripeEvent('invoice.paid', {});
    expect((await deliver({ payload, signature: signature.replace(/t=\d+/, `t=${old}`) })).statusCode).toBe(400);
  });

  it('can come twice, even at once, and change something once', async () => {
    const handle = vi.spyOn(saas.repositories.billing, 'handleEvent');
    saas.stripe.subscriptions.set('sub_1', { id: 'sub_1', status: 'active', prices: ['price_business'], userId: await ana.userId() });
    const event = stripeEvent('customer.subscription.created', { id: 'sub_1' });
    const responses = await Promise.all([deliver(event), deliver(event), deliver(event)]);
    expect(responses.map(({ statusCode }) => statusCode)).toEqual([200, 200, 200]);
    const results = await Promise.all(handle.mock.results.map(({ value }) => value as Promise<boolean>));
    expect(results.filter(Boolean)).toHaveLength(1);

    // It was cancelled since. The old message is not looked at again.
    await subscribe({ status: 'canceled' });
    const asked = saas.stripe.requests.length;
    expect((await deliver(event)).statusCode).toBe(200);
    expect(saas.stripe.requests).toHaveLength(asked);
    expect((await status()).plan?.source).toBe('trial');
  });

  it('can come in any order, because what counts is how things are', async () => {
    saas.setNow(after(20));
    const userId = await ana.userId();
    // The purchase is reported last, and by then it has been changed and paid.
    saas.stripe.subscriptions.set('sub_1', { id: 'sub_1', status: 'active', prices: ['price_business'], userId });
    const invoice = { parent: { subscription_details: { subscription: 'sub_1' } } };
    const session = { subscription: 'sub_1', client_reference_id: userId };
    for (const event of [
      stripeEvent('invoice.paid', invoice),
      stripeEvent('customer.subscription.updated', { id: 'sub_1', status: 'active' }),
      stripeEvent('customer.subscription.created', { id: 'sub_1', status: 'incomplete' }),
      stripeEvent('checkout.session.completed', session),
    ]) {
      expect((await deliver(event)).statusCode).toBe(200);
      expect(await tier()).toBe('business');
    }
    saas.stripe.subscriptions.set('sub_1', { id: 'sub_1', status: 'unpaid', prices: ['price_business'], userId });
    await deliver(stripeEvent('invoice.payment_failed', invoice));
    expect(await status()).toMatchObject({ plan: { tier: 'free' }, subscriptions: [{ status: 'unpaid' }] });
  });

  it('about other apps in the same Stripe account are left alone', async () => {
    const userId = await ana.userId();
    await subscribe({ id: 'sub_lens', prices: ['price_lens_pro'], metadata: { app: 'uralens', user_id: userId } });
    await subscribe({ id: 'sub_none', prices: ['price_lens_pro'], metadata: {} });
    expect((await deliver(stripeEvent('customer.subscription.updated', { id: 'sub_gone' }))).statusCode).toBe(200);
    expect((await deliver(stripeEvent('payout.paid', { id: 'po_1' }))).statusCode).toBe(200);
    expect(await status()).toMatchObject({ plan: { source: 'trial' }, subscriptions: [], portalAvailable: false });
    expect(saas.errors).toEqual([]);
  });

  it('about nobody we know are reported, but accepted', async () => {
    await subscribe({ userId: stableId('user', 'gone') });
    await subscribe({ id: 'sub_2', userId: 'nonsense' });
    expect(saas.errors).toHaveLength(2);
  });

  it('that cannot be handled now are asked for again', async () => {
    await subscribe();
    const event = stripeEvent('customer.subscription.updated', { id: 'sub_1' });
    saas.stripe.setOutage(true);
    expect((await deliver(event)).statusCode).toBe(503);
    saas.stripe.setOutage(false);
    saas.stripe.subscriptions.set('sub_1', { id: 'sub_1', status: 'active', prices: ['price_business'], userId: await ana.userId() });
    expect((await deliver(event)).statusCode).toBe(200);
    expect(await tier()).toBe('business');
    // A price that somebody forgot in the settings must not cost a user their plan.
    saas.stripe.subscriptions.set('sub_1', { id: 'sub_1', status: 'active', prices: ['price_new'], userId: await ana.userId() });
    expect((await deliver(stripeEvent('customer.subscription.updated', { id: 'sub_1' }))).statusCode).toBe(500);
    expect(await tier()).toBe('business');
  });
});

describe('the limits of a plan', () => {
  const connect = async (platform: 'x' | 'threads', key: string, user = ana) => {
    const id = stableId('account', platform, key);
    // Which one came first is told by the millisecond.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await saas.repositories.accounts.connect(
      { id, userId: await user.userId(), platform, platformAccountId: key, handle: key, displayName: key },
      { encryptedAccessToken: 'v1.a', encryptedRefreshToken: null, tokenExpiresAt: null },
    );
    return id;
  };
  const limitOf = (response: { statusCode: number; json(): unknown }) => {
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'PLAN_LIMIT_REACHED' } });
    return (response.json() as { error: { upgrade: unknown } }).error.upgrade;
  };

  it('hold for AI, and let what is there be read', async () => {
    const write = () => ana.send('POST', '/api/briefings/generate', {});
    const draft = (targetPlatforms = ['x']) =>
      ana.send('POST', '/api/ai/repurpose', { title: 'T', contentOrTranscript: 'Text', sourcePlatform: 'youtube', targetPlatforms });
    expect((await write()).statusCode).toBe(201);
    // Used up for today, which is something else than not having it.
    expect((await write()).statusCode).toBe(429);
    expect((await draft()).statusCode).toBe(200);

    saas.setNow(after(20));
    const generate = vi.spyOn(MockAiProvider.prototype, 'generateBriefing');
    expect(limitOf(await write())).toEqual({ feature: 'briefings', tier: 'free', upgradeTo: ['creator', 'business'] });
    expect(limitOf(await draft())).toMatchObject({ feature: 'ai_drafts' });
    expect(generate).not.toHaveBeenCalled();
    generate.mockRestore();
    const { briefing } = (await ana.send('GET', '/api/briefings/latest')).json<{ briefing: unknown }>();
    expect(briefing).not.toBeNull();
    expect((await ana.send('GET', '/api/usage')).json()).toMatchObject({
      manualBriefings: { limit: 0, left: 0 },
      aiDrafts: { limit: 0, left: 0 },
    });
    await subscribe({ prices: ['price_business'] });
    expect((await ana.send('GET', '/api/usage')).json()).toMatchObject({ aiDrafts: { limit: 200, left: 199 } });
  });

  it('hold for the feed, wherever somebody is added to it', async () => {
    saas.setNow(after(20));
    const add = (name: string, tags: string[] = []) =>
      ana.send('POST', '/api/contacts', { displayName: name, tags });
    const ids: string[] = [];
    for (let index = 0; index < 8; index += 1) {
      ids.push((await add(`C${index}`)).json<{ id: string }>().id);
    }
    const select = (includeIds: string[], excludeIds: string[] = []) =>
      ana.send('POST', '/api/contacts/feed-selection', { includeIds, excludeIds });
    expect(limitOf(await select(ids.slice(0, 6)))).toEqual({
      feature: 'watched_contacts',
      tier: 'free',
      upgradeTo: ['creator', 'business'],
    });
    expect((await select(ids.slice(0, 5))).json()).toMatchObject({ inFeed: 5 });
    limitOf(await add('New', ['watchlist']));
    limitOf(await ana.send('PATCH', `/api/contacts/${ids[6]}`, { tags: ['watchlist'] }));
    // Swapping one for another needs no more room.
    expect((await select([ids[6] ?? ''], [ids[0] ?? ''])).json()).toMatchObject({ inFeed: 5 });
    // Others can still be added.
    expect((await add('Plain')).statusCode).toBe(201);
    expect((await ana.send('GET', '/api/usage')).json()).toMatchObject({ watchedContacts: { limit: 5, used: 5 } });
  });

  describe('hold for the number of contacts on Free', () => {
    const add = (name: string, extra: object = {}) =>
      ana.send('POST', '/api/contacts', { displayName: name, ...extra });
    const fill = async (amount: number): Promise<string[]> => {
      const ids: string[] = [];
      for (let index = 0; index < amount; index += 1) {
        const response = await add(`C${index}`, { handles: [{ platform: 'linkedin', handle: `c-${index}` }] });
        expect(response.statusCode).toBe(201);
        ids.push(response.json<{ id: string }>().id);
      }
      return ids;
    };
    const total = async () => {
      const { contacts } = (await ana.send('GET', '/api/usage')).json<{ contacts: unknown }>();
      return contacts;
    };
    const csv = (handles: string[]) => ({
      csv: ['First Name,Last Name,URL,Email Address,Company,Position,Connected On']
        .concat(handles.map((handle) => `New,${handle},https://www.linkedin.com/in/${handle},,,,`))
        .join('\n'),
    });
    const importCsv = (handles: string[]) =>
      ana.send('POST', '/api/contacts/import/linkedin-csv', csv(handles));

    it('which is 25, until somebody is deleted or the plan is larger', async () => {
      saas.setNow(after(20));
      const [first] = await fill(25);
      const refused = await add('One too many');
      expect(limitOf(refused)).toEqual({ feature: 'contacts', tier: 'free', upgradeTo: ['creator', 'business'] });
      expect(refused.json()).toMatchObject({
        error: { message: expect.stringMatching(/Free plan has room for 25 contacts/) as string },
      });
      expect(await total()).toEqual({ limit: 25, used: 25 });
      expect((await ana.send('PATCH', `/api/contacts/${first}`, { notes: 'Met' })).statusCode).toBe(200);
      expect((await ana.send('DELETE', `/api/contacts/${first}`)).statusCode).toBe(204);
      expect((await add('Fits again')).statusCode).toBe(201);
      limitOf(await add('And full again'));
      // Somebody else has their own 25.
      expect((await saas.as(BEN).send('POST', '/api/contacts', { displayName: 'B' })).statusCode).toBe(201);

      await subscribe();
      expect((await add('No limit now')).statusCode).toBe(201);
      expect(await total()).toEqual({ limit: null, used: 26 });
    });

    it('but lets everybody from the trial stay, and be worked with', async () => {
      const ids = await fill(30);
      saas.setNow(after(14));
      const list = async () =>
        (await ana.send('GET', '/api/contacts?limit=100')).json<{ items: { id: string }[] }>().items;
      expect((await list()).map(({ id }) => id).sort()).toEqual([...ids].sort());
      for (const id of ids) {
        expect((await ana.send('GET', `/api/contacts/${id}`)).statusCode).toBe(200);
      }
      const last = `/api/contacts/${ids[29]}`;
      const changes = { displayName: 'New name', tags: ['vip'], pipelineTrack: 'brand' };
      expect((await ana.send('PATCH', last, changes)).json()).toMatchObject({ displayName: 'New name' });
      expect((await ana.send('POST', `${last}/interactions`, {})).statusCode).toBe(200);
      expect((await ana.send('POST', `${last}/follow-up/complete`, {})).statusCode).toBe(200);
      limitOf(await add('Number 31'));
      limitOf(await importCsv(['new-1']));
      expect(await total()).toEqual({ limit: 25, used: 30 });

      for (const id of ids.slice(0, 5)) await ana.send('DELETE', `/api/contacts/${id}`);
      limitOf(await add('Still 25'));
      await ana.send('DELETE', `/api/contacts/${ids[5]}`);
      expect((await add('Below 25')).statusCode).toBe(201);
    });

    it('also in an import, which adds those who still fit and says how many did not', async () => {
      saas.setNow(after(20));
      await fill(22);
      const first = await importCsv(['c-0', 'n-1', 'n-2', 'n-2', 'n-3', 'n-4', 'n-5']);
      expect(first.json()).toEqual({ imported: 3, skipped: 2, overLimit: 2, invalid: 0, totalRows: 7 });
      expect(await total()).toEqual({ limit: 25, used: 25 });
      const names = (await ana.send('GET', '/api/contacts?q=New')).json<{ items: { displayName: string }[] }>();
      expect(names.items.map(({ displayName }) => displayName).sort()).toEqual(['New n-1', 'New n-2', 'New n-3']);

      // Nobody of them fits now, but those who are there already are no reason to refuse.
      expect(limitOf(await importCsv(['n-3', 'n-4']))).toMatchObject({ feature: 'contacts' });
      expect((await importCsv(['c-0', 'n-3'])).json()).toMatchObject({ imported: 0, skipped: 2, overLimit: 0 });
      expect(await total()).toEqual({ limit: 25, used: 25 });
    });

    it('also when many are added at once', async () => {
      saas.setNow(after(20));
      await fill(23);
      const results = await Promise.all([
        ...Array.from({ length: 4 }, (_, index) => add(`At once ${index}`)),
        importCsv(['at-once-1', 'at-once-2', 'at-once-3']),
      ]);
      expect(results.filter(({ statusCode }) => statusCode === 403).length).toBeGreaterThanOrEqual(2);
      expect(await total()).toEqual({ limit: 25, used: 25 });
    });
  });

  it('hold for accounts after a smaller plan, without losing anything', async () => {
    await subscribe({ prices: ['price_business'] });
    const [first, second, third] = [await connect('threads', 'a'), await connect('threads', 'b'), await connect('threads', 'c')];
    const x = await connect('x', 'x');
    const sync = async () => {
      const report = (await ana.send('POST', '/api/sync', {})).json<{ accounts: { connectedAccountId: string; status: string; message: string }[] }>();
      return new Map(report.accounts.map((account) => [account.connectedAccountId, account]));
    };
    expect([...(await sync()).values()].map(({ status: outcome }) => outcome)).toEqual(['ok', 'ok', 'ok', 'ok']);
    const before = (await ana.send('GET', '/api/feed')).body;

    saas.setNow(after(20));
    await subscribe({ prices: ['price_business'], status: 'canceled' });
    const report = await sync();
    // The first two that were connected go on.
    expect([first, second].map((id) => report.get(id)?.status)).toEqual(['ok', 'ok']);
    expect([third, x].map((id) => report.get(id)?.status)).toEqual(['plan_limited', 'plan_limited']);
    expect(report.get(third)?.message).toMatch(/Free plan includes 2 connected accounts/);
    expect(report.get(x)?.message).toMatch(/does not include X/);
    expect((await ana.send('GET', '/api/accounts')).json<{ items: [] }>().items).toHaveLength(4);
    expect(JSON.parse(before)).toMatchObject({ items: expect.any(Array) as unknown });

    // Replying on X costs money, so it is refused before anything is recorded or sent.
    const { items } = (await ana.send('GET', `/api/feed?connectedAccountId=${x}&feedSourceType=owned`)).json<{ items: { id: string }[] }>();
    const reply = await ana.send('POST', `/api/posts/${items[0]?.id}/replies`, { connectedAccountId: x, body: 'Hi', idempotencyKey: 'k' });
    expect(limitOf(reply)).toEqual({ feature: 'x_accounts', tier: 'free', upgradeTo: ['business'] });
    expect(await saas.repositories.outbox.find(await ana.userId(), 'k')).toBeNull();
    limitOf(await ana.send('POST', '/api/contacts/import/x-following', { connectedAccountId: x }));
  });

  it('hold for X, which needs its own pack on Creator', async () => {
    const x = await connect('x', 'x');
    const statusOf = async () =>
      (await ana.send('POST', '/api/sync', {})).json<{ accounts: { status: string }[] }>().accounts[0]?.status;
    expect(await statusOf()).toBe('plan_limited');
    await subscribe({ prices: ['price_creator', 'price_x'] });
    expect(await statusOf()).toBe('ok');
    // The plan's $5 count, not the higher limit of this server.
    expect((await ana.send('GET', '/api/usage')).json()).toMatchObject({ x: { capCents: 500 } });
    // An import that could not all be shown is refused before X is asked.
    const contacts = Array.from({ length: 45 }, (_, index) => ({ displayName: `W${index}`, notes: '', tags: ['watchlist'], handles: [], pipelineTrack: null, pipelineStage: null, nextFollowUpAt: null, nextFollowUpNote: null }));
    await saas.repositories.contacts.createMissing(await ana.userId(), contacts);
    const refused = await ana.send('POST', '/api/contacts/import/x-following', { connectedAccountId: x, limit: 6, addToFeed: true });
    expect(limitOf(refused)).toMatchObject({ feature: 'watched_contacts', tier: 'creator' });
    expect((await ana.send('POST', '/api/contacts/import/x-following', { connectedAccountId: x, limit: 5, addToFeed: true })).statusCode).toBe(200);
  });

  it('are those of each user by themselves', async () => {
    const plans: [SignedIn, PaidPlan][] = [[ana, 'business'], [saas.as(BEN), 'creator']];
    await subscribe({ prices: ['price_business'] });
    for (const [user, plan] of plans) expect(await tier(user)).toBe(plan);
  });
});

describe('without Stripe', () => {
  it('sends people back without giving them anything', async () => {
    await saas.close();
    saas = await startSaas(() => ({
      multiUser: {
        verify: createSupabaseVerifier({
          url: PROJECT,
          fetch: fakeFetch(() => Response.json(saas.supabase.jwks)).fetch,
          now: () => NOW,
        }),
        billing: new MockBillingProvider(),
        webOrigins: [WEB],
      },
    }));
    ana = saas.as(ANA);
    const response = await ana.send('POST', '/api/billing/checkout', { ...PAGES, plan: 'business' });
    expect(response.json()).toEqual({ url: `${WEB}/settings?billing=mock` });
    expect(await status()).toMatchObject({ provider: 'mock', plan: { source: 'trial' } });
    const { payload, signature } = stripeEvent('invoice.paid', {});
    expect((await deliver({ payload, signature })).statusCode).toBe(400);
  });
});
