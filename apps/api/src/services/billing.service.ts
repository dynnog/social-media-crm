import {
  ConflictError,
  createCheckoutInputSchema,
  createPortalInputSchema,
  getBillingInputSchema,
  isPaid,
  NO_ADD_ONS,
  ValidationError,
  type AppUser,
  type BillingLink,
  type BillingRepository,
  type BillingStatus,
  type CreateCheckoutInput,
  type CreatePortalInput,
  type GetBillingInput,
  type UserRepository,
} from '@social-crm/core';
import { z } from 'zod';
import type { BillingProvider } from '../billing/provider.js';
import { parseInput } from './parse-input.js';
import { TIER_NAMES, type PlanService } from './plan.service.js';

export interface BillingService {
  /** Which plan the user has, why, and what is in it. */
  getStatus(input: GetBillingInput): Promise<BillingStatus>;
  /**
   * Returns a page of the payment provider where the user can buy a plan, add-ons, or both. What
   * they get follows from `handleWebhook`, never from coming back from there.
   */
  createCheckout(input: CreateCheckoutInput): Promise<BillingLink>;
  /** Returns the page of the payment provider where the user manages what they have. */
  createPortal(input: CreatePortalInput): Promise<BillingLink>;
  /**
   * Handles a message of the payment provider, exactly as it was received. Rejects with
   * `WebhookSignatureError` if it is not from there. Repeats, and messages in the wrong order,
   * are harmless: what counts is how the subscription is when the message is handled.
   */
  handleWebhook(message: { payload: Uint8Array; signature: string | undefined }): Promise<void>;
}

/** Other states are of no interest once they are over. */
const NEEDS_ATTENTION = new Set(['unpaid', 'incomplete', 'paused']);

export function createBillingService(deps: {
  hasPlans: boolean;
  users: UserRepository;
  billing: BillingRepository;
  provider: BillingProvider;
  plans: PlanService;
  /** Where the web app is. The payment provider only sends people back there. */
  webOrigins: readonly string[];
  now: () => Date;
  reportError: (error: unknown) => void;
}): BillingService {
  const { users, billing, provider, plans } = deps;

  async function customer(userId: string): Promise<AppUser> {
    if (!deps.hasPlans) throw new ConflictError('There is nothing to buy on a personal installation');
    const user = await users.find(userId);
    if (!user) throw new Error('There is no such user');
    return user;
  }

  /** Anything else could use this app's name to send people to a page that looks like it. */
  function assertOwnPage(url: string): void {
    const { origin, username, password } = new URL(url);
    if (!deps.webOrigins.includes(origin) || username || password) {
      throw new ValidationError('Payments can only return to a page of this app');
    }
  }

  return {
    async getStatus(input) {
      const { userId } = parseInput(getBillingInputSchema, input);
      if (!deps.hasPlans) {
        return {
          plan: null,
          trialEndsAt: null,
          subscriptions: [],
          provider: provider.name,
          portalAvailable: false,
        };
      }
      const user = await customer(userId);
      const subscriptions = await billing.listSubscriptions(userId);
      return {
        plan: await plans.planOf(user),
        trialEndsAt: user.trialEndsAt,
        subscriptions: subscriptions.filter(
          (item) => isPaid(item) || NEEDS_ATTENTION.has(item.status),
        ),
        provider: provider.name,
        portalAvailable: user.customerId !== null,
      };
    },

    async createCheckout(input) {
      const { userId, email, plan, interval, successUrl, cancelUrl, ...rest } = parseInput(
        createCheckoutInputSchema,
        input,
      );
      const addOns = { ...NO_ADD_ONS, ...rest.addOns };
      assertOwnPage(successUrl);
      assertOwnPage(cancelUrl);
      const user = await customer(userId);
      const current = await plans.planOf(user);
      if (plan && current.source === 'subscription') {
        throw new ConflictError(
          `You already have the ${TIER_NAMES[current.tier]} plan. Change it under "Manage billing".`,
        );
      }
      // The trial does not count: it ends, and what was added to it would go on being charged.
      if (!plan && current.source !== 'subscription') {
        throw new ValidationError('Add-ons need a paid Creator or Business plan');
      }
      if (addOns.extra_whatsapp > 0 && (plan ?? current.tier) !== 'business') {
        throw new ValidationError('Extra WhatsApp numbers need the Business plan');
      }
      const url = await provider.createCheckout({
        userId,
        customerId: user.customerId,
        email,
        plan,
        interval,
        addOns,
        successUrl,
        cancelUrl,
      });
      return { url };
    },

    async createPortal(input) {
      const { userId, returnUrl } = parseInput(createPortalInputSchema, input);
      assertOwnPage(returnUrl);
      const { customerId } = await customer(userId);
      if (!customerId) throw new ConflictError('You have not bought anything yet');
      return { url: await provider.createPortal({ customerId, returnUrl }) };
    },

    async handleWebhook({ payload, signature }) {
      const { id, type, subscriptionId } = provider.readEvent(payload, signature);
      if (await billing.hasEvent(id)) return;
      // Messages can arrive in any order, and each only says how things were. So this asks how
      // they are, and notes when it asked: a slower answer to an earlier question is older.
      const observedAt = deps.now().toISOString();
      const found = subscriptionId ? await provider.fetchSubscription(subscriptionId) : null;
      let update: Parameters<BillingRepository['handleEvent']>[1] = null;
      if (found) {
        const { userId, customerId, subscription } = found;
        const user = z.uuid().safeParse(userId).success && userId ? await users.find(userId) : null;
        if (user) update = { userId: user.id, customerId, subscription, observedAt };
        else deps.reportError(new Error(`The subscription ${subscription.id} is of nobody here`));
      }
      await billing.handleEvent({ id, type }, update);
    },
  };
}
