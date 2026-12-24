import { z } from 'zod';
import {
  ADD_ONS,
  BILLING_INTERVALS,
  MCP_SCOPES,
  PAID_PLANS,
  SUBSCRIPTION_STATUSES,
  TIERS,
  type EffectivePlan,
  type Entitlements,
  type Subscription,
} from './entitlements.js';

const total = z.int().nonnegative();
const timestamp = z.iso.datetime({ precision: 3 });
const addOnCountsSchema = z.object({ x_pack: total, extra_whatsapp: total });

const entitlementsSchema = z.object({
  connectedAccounts: total,
  xAccounts: total,
  xSpendCentsPerAccount: total,
  contacts: total.nullable(),
  watchedContacts: total,
  manualBriefingsPerDay: total,
  morningBriefing: z.boolean(),
  aiDraftsPerMonth: total,
  mcpScope: z.enum(MCP_SCOPES),
  mcpCallsPerDay: total,
  whatsAppNumbers: total,
}) satisfies z.ZodType<Entitlements>;

const subscriptionSchema = z.object({
  id: z.string(),
  status: z.enum(SUBSCRIPTION_STATUSES),
  plan: z.enum(PAID_PLANS).nullable(),
  interval: z.enum(BILLING_INTERVALS),
  addOns: addOnCountsSchema,
  currentPeriodEnd: timestamp.nullable(),
  cancelsAt: timestamp.nullable(),
}) satisfies z.ZodType<Subscription>;

const effectivePlanSchema = z.object({
  tier: z.enum(TIERS),
  source: z.enum(['subscription', 'trial', 'free']),
  addOns: addOnCountsSchema,
  entitlements: entitlementsSchema,
  trialDaysLeft: total,
}) satisfies z.ZodType<EffectivePlan>;

export const billingStatusSchema = z.object({
  /** `null` on a personal installation, where no plan limits anything and nothing is sold. */
  plan: effectivePlanSchema.nullable(),
  trialEndsAt: timestamp.nullable(),
  /** Those that are paid for, and the ones that need attention. */
  subscriptions: z.array(subscriptionSchema),
  /** What takes the payments. The mock takes none and changes nothing. */
  provider: z.enum(['stripe', 'mock']),
  /** Whether there is anything to manage at the payment provider. */
  portalAvailable: z.boolean(),
});
export type BillingStatus = z.output<typeof billingStatusSchema>;

/** Where to send the user. */
export const billingLinkSchema = z.object({ url: z.url({ protocol: /^https?$/ }) });
export type BillingLink = z.output<typeof billingLinkSchema>;

const userId = z.uuid();
const returnUrl = z.url({ protocol: /^https?$/ }).max(2_000);

export const getBillingInputSchema = z.object({ userId });
export type GetBillingInput = z.input<typeof getBillingInputSchema>;

/** Each by itself. `createCheckoutInputSchema` also has the rule between them. */
export const checkoutFieldsSchema = z.object({
  userId,
  /** Only fills in the form at the payment provider. */
  email: z.email().optional(),
  /** Left out to add something to the plan the user has. */
  plan: z.enum(PAID_PLANS).optional(),
  interval: z.enum(BILLING_INTERVALS).default('month'),
  addOns: z.partialRecord(z.enum(ADD_ONS), z.int().min(0).max(10)).default({}),
  /** Both have to be pages of the web app. */
  successUrl: returnUrl,
  cancelUrl: returnUrl,
});
export const createCheckoutInputSchema = checkoutFieldsSchema.refine(
  ({ plan, addOns }) => plan !== undefined || Object.values(addOns).some((amount) => amount > 0),
  'Choose a plan or an add-on',
);
export type CreateCheckoutInput = z.input<typeof createCheckoutInputSchema>;

export const createPortalInputSchema = z.object({ userId, returnUrl });
export type CreatePortalInput = z.input<typeof createPortalInputSchema>;
