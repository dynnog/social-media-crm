import { WebhookSignatureError } from '@social-crm/core';
import type { BillingProvider } from './provider.js';

/**
 * Stands in for Stripe while there is no key. Nobody pays, so nobody gets anything either: it
 * only sends the user back, with `billing=mock` in the address.
 */
export class MockBillingProvider implements BillingProvider {
  readonly name = 'mock';

  #sendBack(url: string): Promise<string> {
    const target = new URL(url);
    target.searchParams.set('billing', 'mock');
    return Promise.resolve(target.href);
  }

  createCheckout({ successUrl }: { successUrl: string }): Promise<string> {
    return this.#sendBack(successUrl);
  }

  createPortal({ returnUrl }: { returnUrl: string }): Promise<string> {
    return this.#sendBack(returnUrl);
  }

  readEvent(): never {
    throw new WebhookSignatureError('No payment provider is set up here.');
  }

  fetchSubscription(): Promise<null> {
    return Promise.resolve(null);
  }
}
