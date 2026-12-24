/** Who may read the CRM through the MCP server, and what of it. */
import { z } from 'zod';

const userId = z.uuid();
const timestamp = z.iso.datetime({ precision: 3 });

/** So that a token is recognized wherever it turns up, for example by `redactSecrets`. */
export const MCP_TOKEN_PREFIX = 'ucrm_mcp_';
export const MAX_MCP_TOKENS = 10;

/** The token itself is only shown once, when it is made. */
export const mcpTokenSchema = z.object({
  id: z.uuid(),
  label: z.string(),
  /** Its first characters, to tell tokens apart. */
  prefix: z.string(),
  createdAt: timestamp,
  revokedAt: timestamp.nullable(),
});
export type McpToken = z.output<typeof mcpTokenSchema>;

export const mcpTokenListSchema = z.object({ items: z.array(mcpTokenSchema) });

export const newMcpTokenSchema = mcpTokenSchema.extend({ token: z.string() });
export type NewMcpToken = z.output<typeof newMcpTokenSchema>;

export const createMcpTokenInputSchema = z.object({
  userId,
  label: z.string().trim().min(1).max(60),
});
export type CreateMcpTokenInput = z.input<typeof createMcpTokenInputSchema>;

export const listMcpTokensInputSchema = z.object({ userId });
export type ListMcpTokensInput = z.input<typeof listMcpTokensInputSchema>;

export const revokeMcpTokenInputSchema = z.object({ userId, tokenId: z.uuid() });
export type RevokeMcpTokenInput = z.input<typeof revokeMcpTokenInputSchema>;

/**
 * Changes whenever `MCP_META_DISCLOSURE` does in more than its wording. Consent to an earlier
 * version then no longer counts, because it was to something else.
 */
export const MCP_META_CONSENT_VERSION = '2026-12';

/** What the user agrees to. Every app shows exactly this. */
export const MCP_META_DISCLOSURE = {
  title: 'Share Instagram, Facebook and Threads data with AI agents',
  summary:
    'Agents that you connect through MCP, such as Claude or ChatGPT, will be able to read what this app has stored from Meta: posts, comments and the names and handles of the people who wrote them, like and view counts, and your contacts’ handles there.',
  details: [
    'That data then goes to the company behind the agent, and its terms and privacy policy apply to it.',
    'It is only read. Agents cannot post, reply or change anything.',
    'Without your consent, agents still work, but get nothing from Instagram, Facebook or Threads.',
    'You can turn this off at any time. That stops new requests, but does not take back what an agent has already read.',
  ],
} as const;

export const mcpConsentSchema = z.object({
  /** Whether the user agreed to the current version. */
  isGranted: z.boolean(),
  grantedAt: timestamp.nullable(),
  /** The version that they agreed to. */
  version: z.string().nullable(),
  currentVersion: z.string(),
});
export type McpConsent = z.output<typeof mcpConsentSchema>;

export const getMcpConsentInputSchema = z.object({ userId });
export type GetMcpConsentInput = z.input<typeof getMcpConsentInputSchema>;

export const setMcpConsentInputSchema = z.discriminatedUnion('granted', [
  /** With the version that the user was shown. */
  z.object({ userId, granted: z.literal(true), version: z.string().max(40) }),
  z.object({ userId, granted: z.literal(false) }),
]);
export type SetMcpConsentInput = z.input<typeof setMcpConsentInputSchema>;
