import { stableId, type ConnectedAccount, type Platform } from '../src/index.js';

export const USER_ID = stableId('user', 'test');

export function makeAccount(
  platform: Platform,
  key: string,
  overrides: Partial<ConnectedAccount> = {},
): ConnectedAccount {
  return {
    id: stableId('account', platform, key),
    userId: USER_ID,
    platform,
    platformAccountId: key,
    handle: `handle_${key}`,
    displayName: `Account ${key}`,
    status: 'active',
    tokenExpiresAt: null,
    ...overrides,
  };
}
