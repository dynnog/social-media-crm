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
import { accountLimitError, type PlanService } from './plan.service.js';

const LOGIN_LIFETIME_MS = 10 * 60_000;

export interface OAuthResult {
  connectedAccountIds: string[];
  /** How many were left out, because the user's plan has no room for them. */
  leftOut: number;
}

export interface OAuthService {
  capabilities(): Capabilities;
  /**
   * Begins a login. Send the user to `url`. Rejects with `PlanLimitError` if the user's plan has
   * no room for another account, unless there is one that the login could renew.
   */
  start(input: StartOAuthInput): Promise<{ url: string }>;
  /**
   * Finishes a login and stores the accounts it granted, with encrypted tokens.
   * Rejects with `OAuthStateError` unless `start` issued this `state` within the last
   * ten minutes to the same user and it has not been used. Returns no accounts if the user
   * declined. If the plan has room for only some of the new accounts, it takes the first ones.
   */
  complete(input: CompleteOAuthInput): Promise<OAuthResult>;
}

/** What only live mode has. */
export interface LiveOAuth {
  providers: readonly OAuthProvider[];
  vault: TokenVault;
  credentials: CredentialStore;
}

export function createOAuthService(deps: {
  settings: Omit<Capabilities, 'oauthEnabled'>;
  accounts: AccountRepository;
  oauthStates: OAuthStateRepository;
  live: LiveOAuth | null;
  plans: PlanService;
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

  /** Found out now rather than after the user has been to the platform and back. */
  async function assertRoom(userId: string, provider: OAuthProvider): Promise<void> {
    const limits = await deps.plans.limitsOf(userId);
    if (!limits.plan) return;
    const accounts = await deps.accounts.list(userId);
    if (accounts.some(({ platform }) => provider.platforms.includes(platform))) return;
    const isFull = limits.connectedAccounts !== null && accounts.length >= limits.connectedAccounts;
    const [platform = 'instagram'] = provider.platforms;
    if (isFull || (platform === 'x' && limits.xAccounts === 0)) {
      throw accountLimitError(limits, platform);
    }
  }

  return {
    capabilities: () => ({
      ...deps.settings,
      oauthEnabled: { meta: isEnabled('meta'), threads: isEnabled('threads'), x: isEnabled('x') },
    }),

    async start(input) {
      const { userId, provider: name } = parseInput(startOAuthInputSchema, input);
      const { provider, vault } = requireProvider(name);
      await assertRoom(userId, provider);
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
      if (!code) return { connectedAccountIds: [], leftOut: 0 };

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
      const limits = await deps.plans.limitsOf(userId);
      const connectedAccountIds: string[] = [];
      const leftOut: string[] = [];
      for (const { tokens, ...granting } of granted) {
        const account = {
          ...granting,
          id: stableId('account', granting.platform, granting.platformAccountId),
          userId,
        };
        const isConnected = await deps.accounts.connect(
          account,
          await credentials.seal(account, tokens),
          limits.plan ? limits : undefined,
        );
        if (isConnected) connectedAccountIds.push(account.id);
        else leftOut.push(account.platform);
      }
      const [platform] = leftOut;
      if (platform && connectedAccountIds.length === 0) throw accountLimitError(limits, platform);
      return { connectedAccountIds, leftOut: leftOut.length };
    },
  };
}
