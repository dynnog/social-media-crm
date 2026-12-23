/** Each needs its own app credentials. `meta` covers Instagram and Facebook Pages. */
export const OAUTH_PROVIDERS = ['meta', 'threads', 'x'] as const;
export type OAuthProviderName = (typeof OAUTH_PROVIDERS)[number];
