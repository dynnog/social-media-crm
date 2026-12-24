/**
 * Money is counted in whole micro-USD, never in fractions of a dollar: adding those up
 * drifts, and a cap has to hold exactly.
 */
export const MICROS_PER_CENT = 10_000;
export const MICROS_PER_USD = 100 * MICROS_PER_CENT;

/**
 * What X charges for each item, in micro-USD, for accounts that do not own the developer
 * app. The owner's own posts cost less, so for them this counts too much, never too little.
 * From https://docs.x.com/x-api/getting-started/pricing, December 2026.
 */
export const X_COSTS = {
  /** A post or a reply that is read. */
  post: 5_000,
  /** A profile, also of an account that is followed. */
  user: 10_000,
  /** A reply that is sent. */
  reply: 15_000,
  /** A reply that is sent with a link in it. */
  replyWithLink: 200_000,
} as const;

/** Rounded up, so that it never looks like less than it is. */
export const toCents = (micros: number): number => Math.ceil(micros / MICROS_PER_CENT);

/** Limits what may be spent on a platform that charges for each item. */
export interface SpendBudget {
  /**
   * Sets aside the cost of up to `wanted` items of `itemCost` micro-USD each. Returns how
   * many, or `null` if fewer than `minimum` fit.
   */
  reserve(itemCost: number, wanted: number, minimum: number): Promise<number | null>;
  /** Gives back micro-USD that were reserved but not spent. */
  release(micros: number): Promise<void>;
}
