/** The API as anybody with an Ura account uses it, with a pretended Supabase and Stripe. */
import {
  createAdapterRegistry,
  MICROS_PER_USD,
  MockAiProvider,
  MockMetaAdapter,
  MockXAdapter,
  trialEndFrom,
  type Repositories,
} from '@social-crm/core';
import {
  createRepositories,
  openLocalDatabase,
  schema,
  type DatabaseConnection,
} from '@social-crm/db';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import Stripe from 'stripe';
import { afterAll } from 'vitest';
import { createSupabaseVerifier } from '../../src/auth/supabase-jwt.js';
import { StripeBillingProvider, type StripePrices } from '../../src/billing/stripe.provider.js';
import { createServices, DEFAULT_QUOTAS, type ServiceDependencies } from '../../src/index.js';
import { buildServer } from '../../src/server.js';

export const PROJECT = 'https://abc.supabase.co';
export const ISSUER = `${PROJECT}/auth/v1`;
export const WEB = 'https://app.example.com';
export const NOW = new Date('2026-06-01T12:00:00.000Z');
export const DAY_MS = 86_400_000;

/** The other side of `fetch`, for everything that must never leave the tests. */
export type Answer = (request: Request) => Response | Promise<Response>;
export function fakeFetch(answer: Answer) {
  const seen: Request[] = [];
  const request: typeof fetch = async (input, init) => {
    const outgoing = new Request(input, init);
    seen.push(outgoing.clone());
    return answer(outgoing);
  };
  return { fetch: request, seen };
}

export async function createSupabase(algorithm: 'ES256' | 'RS256' = 'ES256') {
  const { publicKey, privateKey } = await generateKeyPair(algorithm, { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'key-1', alg: algorithm, use: 'sig' };
  /** Seconds, on the clock of the test. */
  const sign = (
    sub: string,
    { now = NOW, lifetime = 3_600, ...claims }: JWTPayload & { now?: Date; lifetime?: number } = {},
  ): Promise<string> => {
    const seconds = Math.floor(now.getTime() / 1_000);
    return new SignJWT({
      iss: ISSUER,
      aud: 'authenticated',
      role: 'authenticated',
      email: `${sub.slice(-4)}@example.com`,
      iat: seconds,
      exp: seconds + lifetime,
      sub,
      ...claims,
    })
      .setProtectedHeader({ alg: algorithm, kid: 'key-1', typ: 'JWT' })
      .sign(privateKey);
  };
  return { jwks: { keys: [jwk] }, sign, publicKey, privateKey };
}

export const PRICES: StripePrices = {
  creator: { month: ['price_creator', 'price_creator_2025'], year: ['price_creator_year'] },
  business: { month: ['price_business'], year: ['price_business_year'] },
  x_pack: { month: ['price_x'], year: [] },
  extra_whatsapp: { month: ['price_whatsapp'], year: [] },
};
const WEBHOOK_SECRET = 'whsec_test_secret';

export interface FakeSubscription {
  id: string;
  status: string;
  userId?: string | undefined;
  prices: string[];
  customer?: string;
  cancelAt?: number | null;
  metadata?: Record<string, string>;
}

/** Stripe with the subscriptions that a test puts there. */
export function createStripe() {
  const subscriptions = new Map<string, FakeSubscription>();
  const periodEnd = Math.floor(NOW.getTime() / 1_000) + 30 * 86_400;
  const toResponse = (item: FakeSubscription) => ({
    id: item.id,
    object: 'subscription',
    status: item.status,
    customer: item.customer ?? `cus_${item.id}`,
    cancel_at: item.cancelAt ?? null,
    cancel_at_period_end: false,
    metadata: item.metadata ?? { app: 'social_crm', user_id: item.userId ?? '' },
    items: {
      object: 'list',
      data: item.prices.map((price, index) => ({
        id: `si_${index}`,
        quantity: 1,
        current_period_end: periodEnd,
        price: { id: price },
      })),
    },
  });
  let outage = false;
  const { fetch: request, seen } = fakeFetch(async ({ url }) => {
    const { pathname } = new URL(url);
    if (outage) return Response.json({ error: { message: 'cus_SECRET is down' } }, { status: 500 });
    if (pathname === '/v1/checkout/sessions') {
      return Response.json({ id: 'cs_1', url: 'https://checkout.stripe.com/c/cs_1' });
    }
    if (pathname === '/v1/billing_portal/sessions') {
      return Response.json({ id: 'bps_1', url: 'https://billing.stripe.com/p/bps_1' });
    }
    const found = subscriptions.get(pathname.split('/').at(-1) ?? '');
    return found
      ? Response.json(toResponse(found))
      : Response.json({ error: { type: 'invalid_request_error', code: 'resource_missing' } }, { status: 404 });
  });
  return {
    subscriptions,
    requests: seen,
    setOutage: (value: boolean) => {
      outage = value;
    },
    provider: new StripeBillingProvider({
      secretKey: 'sk_test_secret',
      webhookSecret: WEBHOOK_SECRET,
      prices: PRICES,
      fetch: request,
    }),
  };
}

let events = 0;
/** What Stripe sends, with its signature. */
export function stripeEvent(type: string, object: object, id = `evt_${(events += 1)}`) {
  const payload = JSON.stringify({ id, object: 'event', type, data: { object } });
  const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  return { id, payload, signature };
}

export interface Saas {
  app: FastifyInstance;
  connection: DatabaseConnection;
  repositories: Repositories;
  stripe: ReturnType<typeof createStripe>;
  supabase: Awaited<ReturnType<typeof createSupabase>>;
  errors: unknown[];
  logged: () => string;
  setNow: (now: Date) => void;
  /** Sends requests as somebody who is signed in. */
  as: (authUserId: string) => SignedIn;
  close: () => Promise<void>;
}
export interface SignedIn {
  send: (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) => Promise<LightMyRequestResponse>;
  /** The id of this user in our own database. Adds them, with a trial from `NOW` on. */
  userId: () => Promise<string>;
}

/** Opening one takes much longer than emptying it, so the tests of a file share it. */
let shared: Promise<DatabaseConnection> | undefined;
afterAll(async () => (await shared)?.close());
async function emptyDatabase(): Promise<DatabaseConnection> {
  const connection = await (shared ??= openLocalDatabase());
  // Everything that belongs to a user goes with them.
  await connection.db.delete(schema.users);
  await connection.db.delete(schema.stripeWebhookEvents);
  await connection.db.delete(schema.platformProfileCache);
  return connection;
}

export async function startSaas(
  overrides: (repositories: Repositories) => Partial<ServiceDependencies> = () => ({}),
): Promise<Saas> {
  const connection = await emptyDatabase();
  const repositories = createRepositories(connection.db);
  const supabase = await createSupabase();
  const stripe = createStripe();
  const errors: unknown[] = [];
  let log = '';
  let now = NOW;
  const verify = createSupabaseVerifier({
    url: PROJECT,
    fetch: fakeFetch(() => Response.json(supabase.jwks)).fetch,
    now: () => now,
  });
  const services = createServices({
    repositories,
    adapters: createAdapterRegistry([
      new MockMetaAdapter({ now: () => now }),
      new MockXAdapter({ now: () => now }),
    ]),
    ai: new MockAiProvider(),
    quotas: { ...DEFAULT_QUOTAS, xSpend: { perMonth: 100 * MICROS_PER_USD, perSync: MICROS_PER_USD } },
    multiUser: { verify, billing: stripe.provider, webOrigins: [WEB] },
    now: () => now,
    reportError: (error) => errors.push(error),
    ...overrides(repositories),
  });
  const app = await buildServer({
    services,
    authenticate: services.auth.authenticate,
    allowedOrigins: [WEB],
    log: { write: (line) => void (log += line) },
  });
  return {
    app,
    connection,
    repositories,
    stripe,
    supabase,
    errors,
    logged: () => log,
    setNow: (value) => {
      now = value;
    },
    as: (authUserId) => ({
      async send(method, url, payload) {
        const authorization = `Bearer ${await supabase.sign(authUserId, { now })}`;
        const options: InjectOptions = {
          method,
          url,
          headers: { authorization, origin: WEB, host: 'api.example.com' },
          remoteAddress: '203.0.113.7',
          ...(payload && { payload }),
        };
        return app.inject(options);
      },
      userId: async () => (await repositories.users.provision(authUserId, trialEndFrom(NOW))).id,
    }),
    close: () => app.close(),
  };
}
