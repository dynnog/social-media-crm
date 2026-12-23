import {
  completeOAuthInputSchema,
  createPkce,
  createState,
  hashState,
  OAuthNotConfiguredError,
  OAuthRejectedError,
  OAuthStateError,
  stableId,
  startOAuthInputSchema,
  type AccountRepository,
  type AdapterMode,
  type Capabilities,
  type CompleteOAuthInput,
  type OAuthProvider,
  type OAuthProviderName,
  type OAuthStateRepository,
  type StartOAuthInput,
  type TokenVault,
} from '@social-crm/core';
import type { CredentialStore } from './credential-store.js';
import { parseInput } from './parse-input.js';

const LOGIN_LIFETIME_MS = 10 * 60_000;

export interface OAuthService {
  capabilities(): Capabilities;
  /** Begins a login. Send the user to `url`. */
  start(input: StartOAuthInput): Promise<{ url: string }>;
  /**
   * Finishes a login and stores the accounts it granted, with encrypted tokens.
   * Rejects with `OAuthStateError` unless `start` issued this `state` within the last
   * ten minutes and it has not been used. Returns no accounts if the user declined.
   */
  complete(input: CompleteOAuthInput): Promise<{ connectedAccountIds: string[] }>;
}

/** What only live mode has. */
export interface LiveOAuth {
  providers: readonly OAuthProvider[];
  vault: TokenVault;
  credentials: CredentialStore;
}

export function createOAuthService(deps: {
  adapterMode: AdapterMode;
  accounts: AccountRepository;
  oauthStates: OAuthStateRepository;
  live: LiveOAuth | null;
  now: () => Date;
}): OAuthService {
  const { live } = deps;
  const isEnabled = (name: OAuthProviderName): boolean =>
    live?.providers.some((provider) => provider.name === name) ?? false;

  const requireProvider = (name: OAuthProviderName) => {
    const provider = live?.providers.find((candidate) => candidate.name === name);
    if (!live || !provider) throw new OAuthNotConfiguredError(name);
    return { ...live, provider };
  };

  return {
    capabilities: () => ({
      adapterMode: deps.adapterMode,
      oauthEnabled: { meta: isEnabled('meta'), threads: isEnabled('threads'), x: isEnabled('x') },
    }),

    async start(input) {
      const { userId, provider: name } = parseInput(startOAuthInputSchema, input);
      const { provider, vault } = requireProvider(name);
      const state = createState();
      const stateHash = await hashState(state);
      const { codeVerifier, codeChallenge } = await createPkce();
      const now = deps.now();
      await deps.oauthStates.save(
        {
          stateHash,
          userId,
          provider: name,
          encryptedCodeVerifier: await vault.encrypt(codeVerifier, `oauth:${stateHash}`),
          expiresAt: new Date(now.getTime() + LOGIN_LIFETIME_MS).toISOString(),
        },
        now.toISOString(),
      );
      return { url: provider.authorizeUrl({ state, codeChallenge }) };
    },

    async complete(input) {
      const { userId, provider: name, code, state } = parseInput(completeOAuthInputSchema, input);
      const { provider, vault, credentials } = requireProvider(name);
      const login = state ? await deps.oauthStates.take(await hashState(state)) : null;
      if (
        !login ||
        login.userId !== userId ||
        login.provider !== name ||
        Date.parse(login.expiresAt) <= deps.now().getTime()
      ) {
        throw new OAuthStateError();
      }
      if (!code) return { connectedAccountIds: [] };

      const codeVerifier = await vault.decrypt(
        login.encryptedCodeVerifier,
        `oauth:${login.stateHash}`,
      );
      const granted = await provider.connect({ code, codeVerifier });
      if (granted.length === 0) {
        throw new OAuthRejectedError(
          'No accounts were shared. Choose at least one Facebook Page when connecting.',
        );
      }
      const connectedAccountIds: string[] = [];
      for (const { tokens, ...account } of granted) {
        const id = stableId('account', account.platform, account.platformAccountId);
        await deps.accounts.connect(
          { ...account, id, userId },
          await credentials.seal(account, tokens),
        );
        connectedAccountIds.push(id);
      }
      return { connectedAccountIds };
    },
  };
}
