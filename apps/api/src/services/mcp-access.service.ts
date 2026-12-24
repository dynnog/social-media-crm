import {
  getMcpConsentInputSchema,
  MCP_META_CONSENT_VERSION,
  setMcpConsentInputSchema,
  ValidationError,
  type GetMcpConsentInput,
  type McpConsent,
  type McpScope,
  type SetMcpConsentInput,
  type Tier,
  type UserRepository,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';
import type { PlanService } from './plan.service.js';

/** What the MCP server may show the agents of one user. */
export interface McpAccess {
  /** `null` on a personal installation. */
  tier: Tier | null;
  scope: McpScope;
  /** `null` for no limit from a plan. */
  callsPerDay: number | null;
  /** Whether the user agreed that agents get data from Instagram, Facebook and Threads. */
  sharesMetaData: boolean;
}

export interface McpAccessService {
  getConsent(input: GetMcpConsentInput): Promise<McpConsent>;
  /**
   * Gives or takes back consent, which the MCP server notices with the next call. Rejects with
   * `ValidationError` if the user was shown another version than the current one.
   */
  setConsent(input: SetMcpConsentInput): Promise<McpConsent>;
  /** Always looked up again, so that a change counts at once. */
  getAccess(input: GetMcpConsentInput): Promise<McpAccess>;
}

export function createMcpAccessService(deps: {
  users: UserRepository;
  plans: PlanService;
  now: () => Date;
}): McpAccessService {
  const { users, plans, now } = deps;

  async function getConsent(userId: string): Promise<McpConsent> {
    const consent = (await users.find(userId))?.mcpMetaConsent ?? null;
    return {
      isGranted: consent?.version === MCP_META_CONSENT_VERSION,
      grantedAt: consent?.grantedAt ?? null,
      version: consent?.version ?? null,
      currentVersion: MCP_META_CONSENT_VERSION,
    };
  }

  return {
    getConsent: (input) => getConsent(parseInput(getMcpConsentInputSchema, input).userId),

    async setConsent(input) {
      const { userId, ...choice } = parseInput(setMcpConsentInputSchema, input);
      if (choice.granted && choice.version !== MCP_META_CONSENT_VERSION) {
        throw new ValidationError('What you would agree to has changed. Reload the page and read it again.');
      }
      await users.setMcpMetaConsent(
        userId,
        choice.granted ? { grantedAt: now().toISOString(), version: choice.version } : null,
      );
      return getConsent(userId);
    },

    async getAccess(input) {
      const { userId } = parseInput(getMcpConsentInputSchema, input);
      const [limits, consent] = await Promise.all([plans.limitsOf(userId), getConsent(userId)]);
      return {
        tier: limits.plan?.tier ?? null,
        scope: limits.mcpScope,
        callsPerDay: limits.mcpCallsPerDay,
        sharesMetaData: consent.isGranted,
      };
    },
  };
}
