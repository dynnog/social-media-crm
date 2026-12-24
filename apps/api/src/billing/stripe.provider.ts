import {
  ADD_ONS,
  BILLING_INTERVALS,
  BillingUnavailableError,
  NO_ADD_ONS,
  PAID_PLANS,
  SUBSCRIPTION_STATUSES,
  ValidationError,
  WebhookSignatureError,
  type AddOn,
  type BillingInterval,
  type PaidPlan,
} from '@social-crm/core';
import Stripe from 'stripe';
import type {
  BillingEvent,
  BillingProvider,
  CheckoutRequest,
  ProviderSubscription,
} from './provider.js';

/** Marks what belongs to this app, because other apps can use the same Stripe account. */
const APP = 'social_crm';
const TIMEOUT_MS = 10_000;

export type StripeProduct = PaidPlan | AddOn;
/**
 * The ids of the prices. The first is what is sold now. Others are what people paid before, and
 * still count for those who do.
 */
export type StripePrices = Record<StripeProduct, Record<BillingInterval, readonly string[]>>;

const toIso = (seconds: number): string => new Date(seconds * 1_000).toISOString();
const idOf = (item: string | { id: string } | null | undefined): string | null =>
  typeof item === 'string' ? item : (item?.id ?? null);

/** Enough to find the request in Stripe's own log. */
const describe = (error: unknown): string =>
  error instanceof Stripe.errors.StripeError
    ? `${error.type}, status ${error.statusCode ?? 'none'}, code ${error.code ?? 'none'}, request ${error.requestId ?? 'none'}`
    : `Not an answer from Stripe: ${error instanceof Error ? error.name : 'unknown'}`;

function subscriptionIn(event: Stripe.Event): string | null {
  switch (event.type) {
    case 'checkout.session.completed':
      return idOf(event.data.object.subscription);
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return event.data.object.id;
    case 'invoice.paid':
    case 'invoice.payment_failed':
      return idOf(event.data.object.parent?.subscription_details?.subscription);
    default:
      return null;
  }
}

export class StripeBillingProvider implements BillingProvider {
  readonly name = 'stripe';
  readonly #stripe: Stripe;
  readonly #webhookSecret: string;
  readonly #prices: StripePrices;

  constructor(options: {
    secretKey: string;
    webhookSecret: string;
    prices: StripePrices;
    fetch?: typeof fetch;
  }) {
    this.#stripe = new Stripe(options.secretKey, {
      httpClient: Stripe.createFetchHttpClient(options.fetch),
      timeout: TIMEOUT_MS,
      maxNetworkRetries: 1,
      telemetry: false,
    });
    this.#webhookSecret = options.webhookSecret;
    this.#prices = options.prices;
  }

  /** Neither the user nor the log gets to see what Stripe says, because it can name customers. */
  async #ask<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      throw new BillingUnavailableError("Stripe can't be reached right now. Try again in a moment.", {
        cause: new Error(describe(error)),
      });
    }
  }

  #lineItems({ plan, interval, addOns }: CheckoutRequest) {
    const wanted: [StripeProduct, number][] = [
      ...(plan ? [[plan, 1] as [StripeProduct, number]] : []),
      ...ADD_ONS.map((addOn): [StripeProduct, number] => [addOn, addOns[addOn]]),
    ];
    return wanted.flatMap(([product, quantity]) => {
      if (quantity === 0) return [];
      const price = this.#prices[product][interval][0];
      if (price) return [{ price, quantity }];
      // Stripe cannot mix monthly and yearly prices in one purchase.
      throw new ValidationError(
        interval === 'year' && plan && product !== plan
          ? 'Add-ons are paid by the month. Get the yearly plan first, and then add them.'
          : 'This is not for sale here.',
      );
    });
  }

  async createCheckout(request: CheckoutRequest): Promise<string> {
    const { userId, customerId, email } = request;
    const metadata = { app: APP, user_id: userId };
    const lineItems = this.#lineItems(request);
    const session = await this.#ask(() =>
      this.#stripe.checkout.sessions.create({
        mode: 'subscription',
        line_items: lineItems,
        client_reference_id: userId,
        ...(customerId ? { customer: customerId } : email ? { customer_email: email } : {}),
        metadata,
        subscription_data: { metadata },
        success_url: request.successUrl,
        cancel_url: request.cancelUrl,
      }),
    );
    if (!session.url) throw new BillingUnavailableError('Stripe did not open a page to pay on.');
    return session.url;
  }

  async createPortal(request: { customerId: string; returnUrl: string }): Promise<string> {
    const session = await this.#ask(() =>
      this.#stripe.billingPortal.sessions.create({
        customer: request.customerId,
        return_url: request.returnUrl,
      }),
    );
    return session.url;
  }

  readEvent(payload: Uint8Array, signature: string | undefined): BillingEvent {
    let event: Stripe.Event;
    try {
      event = this.#stripe.webhooks.constructEvent(
        Buffer.from(payload),
        signature ?? '',
        this.#webhookSecret,
      );
    } catch {
      // Without the cause, which holds the whole payload.
      throw new WebhookSignatureError('This was not signed by Stripe.');
    }
    return { id: event.id, type: event.type, subscriptionId: subscriptionIn(event) };
  }

  async fetchSubscription(subscriptionId: string): Promise<ProviderSubscription | null> {
    const found = await this.#ask(async () => {
      try {
        return await this.#stripe.subscriptions.retrieve(subscriptionId);
      } catch (error) {
        if (error instanceof Stripe.errors.StripeInvalidRequestError && error.statusCode === 404) {
          return null;
        }
        throw error;
      }
    });
    return found && this.#read(found);
  }

  #read(source: Stripe.Subscription): ProviderSubscription | null {
    const addOns = { ...NO_ADD_ONS };
    let plan: PaidPlan | null = null;
    let interval: BillingInterval = 'month';
    let isKnown = false;
    for (const item of source.items.data) {
      const matches = (product: StripeProduct) =>
        BILLING_INTERVALS.find((name) => this.#prices[product][name].includes(item.price.id));
      for (const product of [...PAID_PLANS, ...ADD_ONS]) {
        const match = matches(product);
        if (!match) continue;
        isKnown = true;
        interval = match;
        if (product === 'creator' || product === 'business') plan = product;
        else addOns[product] += item.quantity ?? 1;
      }
    }
    if (!isKnown) {
      if (source.metadata['app'] !== APP) return null;
      // Rather than taking away what somebody pays for. Stripe tries again for days.
      throw new Error(
        `The subscription ${source.id} has no price from STRIPE_PRICE_*. Add the ids of earlier prices after the current ones.`,
      );
    }
    const status = SUBSCRIPTION_STATUSES.find((name) => name === source.status);
    if (!status) throw new Error(`Stripe has a new kind of status for ${source.id}`);
    const periodEnds = source.items.data.map((item) => item.current_period_end);
    const periodEnd = periodEnds.length > 0 ? Math.min(...periodEnds) : null;
    const cancelsAt = source.cancel_at ?? (source.cancel_at_period_end ? periodEnd : null);
    return {
      subscription: {
        id: source.id,
        status,
        plan,
        interval,
        addOns,
        currentPeriodEnd: periodEnd === null ? null : toIso(periodEnd),
        cancelsAt: cancelsAt === null ? null : toIso(cancelsAt),
      },
      customerId: idOf(source.customer) ?? '',
      userId: source.metadata['user_id'] ?? null,
    };
  }
}
