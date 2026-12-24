import type {
  AddOnCounts,
  BillingInterval,
  PaidPlan,
  Subscription,
} from '@social-crm/core';

export interface CheckoutRequest {
  userId: string;
  /** Of an earlier purchase, so that everything is in one place there. */
  customerId: string | null;
  email: string | undefined;
  plan: PaidPlan | undefined;
  interval: BillingInterval;
  addOns: AddOnCounts;
  successUrl: string;
  cancelUrl: string;
}

/** Something that happened there, reduced to what it is about. */
export interface BillingEvent {
  id: string;
  type: string;
  /** `null` if it is about nothing that matters here. */
  subscriptionId: string | null;
}

export interface ProviderSubscription {
  subscription: Subscription;
  customerId: string;
  /** Whom it was sold to, as noted there at the time. */
  userId: string | null;
}

/**
 * Takes the payments. Methods reject with `BillingUnavailableError` if it fails or cannot be
 * reached.
 */
export interface BillingProvider {
  readonly name: 'stripe' | 'mock';
  /** Returns a page where the user can pay. Rejects with `ValidationError` for a mix it cannot sell. */
  createCheckout(request: CheckoutRequest): Promise<string>;
  /** Returns a page where the user can see invoices, change the card, or cancel. */
  createPortal(request: { customerId: string; returnUrl: string }): Promise<string>;
  /** `payload` as it was received. Throws `WebhookSignatureError` unless the provider sent it. */
  readEvent(payload: Uint8Array, signature: string | undefined): BillingEvent;
  /** How a subscription is right now. `null` if there is none, or it belongs to another app. */
  fetchSubscription(subscriptionId: string): Promise<ProviderSubscription | null>;
}
