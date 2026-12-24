import type { McpAccess } from '@social-crm/api';
import { META_PLATFORMS, PlanLimitError, tiersWith } from '@social-crm/core';
import type { CallLimiter } from './call-limiter.js';
import { createReader, type CrmReader, type ReadServices } from './reader.js';

export interface GateOptions {
  services: ReadServices;
  userId: string;
  allowPrivateNotes: boolean;
  countCall: CallLimiter;
}

/** Added to every answer from which something was left out. */
export interface ConsentNotice {
  metaDataExcluded: true;
  consentRequired: { platforms: readonly string[]; message: string };
}
const NOTICE: ConsentNotice = {
  metaDataExcluded: true,
  consentRequired: {
    platforms: META_PLATFORMS,
    message:
      'Everything from Instagram, Facebook and Threads was left out, because the user has not agreed to share it with AI agents. Only they can do that, in the settings of the app.',
  },
};

/** What a call gets once it was let through. */
export interface Passage {
  reader: CrmReader;
  /** Empty if nothing was left out. */
  notice: ConsentNotice | Record<string, never>;
}
/** Has to be passed by every tool call and resource, before anything is read. */
export type Gate = (request: { isTriage: boolean }) => Promise<Passage>;

/**
 * Looks up what the user allows and what their plan has, for each call again: someone who takes
 * their consent back must not have to wait until their agent connects the next time.
 */
export function createGate(options: GateOptions): Gate {
  const { services, userId, allowPrivateNotes, countCall } = options;
  return async ({ isTriage }) => {
    const access = await services.mcpAccess.getAccess({ userId });
    countCall(userId, access.callsPerDay);
    if (access.scope !== 'full' && !isTriage) throw notInPlan(access);
    const { sharesMetaData } = access;
    return {
      reader: createReader({ services, userId, allowPrivateNotes, sharesMetaData }),
      notice: sharesMetaData ? {} : NOTICE,
    };
  };
}

function notInPlan({ tier }: McpAccess): PlanLimitError {
  const current = tier ?? 'free';
  return new PlanLimitError(
    "The user's plan only lets agents read unanswered comments, with get_unanswered_comments or crm://triage/unanswered. Creator and Business include everything else.",
    'mcp',
    current,
    tiersWith(current, ({ mcpScope }) => mcpScope === 'full'),
  );
}
