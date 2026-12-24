import {
  AdapterError,
  AuthExpiredError,
  OAuthRejectedError,
  PLATFORM_LABELS,
  VaultError,
  type AccessTokenProvider,
  type AccountRepository,
  type ConnectedAccount,
  type OAuthProvider,
  type OAuthProviderName,
  type OAuthTokens,
  type StoredCredentials,
  type TokenVault,
} from '@social-crm/core';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How long before expiry a token is renewed. */
const RENEW_BEFORE: Record<OAuthProviderName, number> = {
  x: 5 * MINUTE,
  // Lasts 60 days and can only be renewed while it still works.
  threads: 30 * DAY,
  // Has no expiry date.
  meta: 0,
};

/** The only place where tokens are in plaintext between a platform and the database. */
export interface CredentialStore {
  accessTokenFor: AccessTokenProvider;
  seal(
    account: Pick<ConnectedAccount, 'userId' | 'platform' | 'platformAccountId'>,
    tokens: OAuthTokens,
  ): Promise<StoredCredentials>;
}

export function createCredentialStore(deps: {
  accounts: AccountRepository;
  vault: TokenVault;
  providers: readonly OAuthProvider[];
  /**
   * Whether tokens still open that do not say whose they are, as they were stored before there
   * was more than one user. Each is stored in the new way when it is renewed.
   */
  acceptsTokensWithoutOwner: boolean;
  now: () => Date;
}): CredentialStore {
  const { accounts, vault, now } = deps;
  /**
   * One lookup per account at a time. X's refresh tokens work once, so two parallel
   * renewals would log the account out.
   */
  const inFlight = new Map<string, Promise<string>>();

  type Owner = Pick<ConnectedAccount, 'userId' | 'platform' | 'platformAccountId'>;
  type Kind = 'access' | 'refresh';
  const oldContextOf = (account: Owner, kind: Kind) =>
    `${account.platform}:${account.platformAccountId}:${kind}`;
  /** With the user, so that a token copied to somebody else's account does not open there. */
  const contextOf = (account: Owner, kind: Kind) =>
    `${account.userId}:${oldContextOf(account, kind)}`;

  async function open(sealed: string, account: Owner, kind: Kind): Promise<string> {
    try {
      return await vault.decrypt(sealed, contextOf(account, kind));
    } catch (error) {
      if (!deps.acceptsTokensWithoutOwner || !(error instanceof VaultError)) throw error;
      return vault.decrypt(sealed, oldContextOf(account, kind));
    }
  }

  const seal: CredentialStore['seal'] = async (account, tokens) => ({
    encryptedAccessToken: await vault.encrypt(tokens.accessToken, contextOf(account, 'access')),
    encryptedRefreshToken:
      tokens.refreshToken &&
      (await vault.encrypt(tokens.refreshToken, contextOf(account, 'refresh'))),
    tokenExpiresAt: tokens.expiresAt,
  });

  async function load(account: ConnectedAccount): Promise<string> {
    const stored = await accounts.findCredentials(account.userId, account.id);
    if (!stored) throw new AuthExpiredError(account.platform, account.id);
    const accessToken = await open(stored.encryptedAccessToken, account, 'access');
    if (stored.tokenExpiresAt === null) return accessToken;

    const remaining = Date.parse(stored.tokenExpiresAt) - now().getTime();
    const provider = deps.providers.find((item) => item.platforms.includes(account.platform));
    if (provider && remaining > RENEW_BEFORE[provider.name]) return accessToken;

    const refreshToken =
      stored.encryptedRefreshToken &&
      (await open(stored.encryptedRefreshToken, account, 'refresh'));
    let renewed: OAuthTokens;
    try {
      if (!provider) throw new OAuthRejectedError(`No ${PLATFORM_LABELS[account.platform]} login is configured`);
      renewed = await provider.refresh({
        accessToken,
        refreshToken,
        expiresAt: stored.tokenExpiresAt,
      });
    } catch (error) {
      if (remaining > 0) return accessToken;
      if (error instanceof OAuthRejectedError) {
        throw new AuthExpiredError(account.platform, account.id, { cause: error });
      }
      throw new AdapterError(account.platform, `Couldn't renew access to ${PLATFORM_LABELS[account.platform]}`, {
        cause: error,
      });
    }
    // Saved before it is used, and never ignored if that fails: X has already cancelled
    // the refresh token that is still in the database.
    await accounts.saveCredentials(account.userId, account.id, await seal(account, renewed));
    return renewed.accessToken;
  }

  return {
    seal,
    accessTokenFor(account) {
      if (account.status !== 'active') {
        return Promise.reject(new AuthExpiredError(account.platform, account.id));
      }
      const current = inFlight.get(account.id);
      if (current) return current;
      const started = load(account).finally(() => inFlight.delete(account.id));
      inFlight.set(account.id, started);
      return started;
    },
  };
}
