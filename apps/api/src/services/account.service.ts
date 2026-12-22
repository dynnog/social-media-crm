import {
  listAccountsInputSchema,
  type AccountRepository,
  type ConnectedAccount,
  type ListAccountsInput,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';

export interface AccountService {
  /** All of the user's connected accounts, by platform then handle. Never includes tokens. */
  listAccounts(input: ListAccountsInput): Promise<ConnectedAccount[]>;
}

export function createAccountService(deps: { accounts: AccountRepository }): AccountService {
  return {
    async listAccounts(input) {
      const { userId } = parseInput(listAccountsInputSchema, input);
      return deps.accounts.list(userId);
    },
  };
}
