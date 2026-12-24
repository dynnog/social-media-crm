import { createServices, type Services } from '@social-crm/api';
import {
  createAdapterRegistry,
  MCP_META_CONSENT_VERSION,
  MockAiProvider,
  MockMetaAdapter,
  MockXAdapter,
} from '@social-crm/core';
import { createRepositories, SEED_USER_ID, type DatabaseConnection } from '@social-crm/db';
import { vi } from 'vitest';
import { createCallLimiter } from '../src/index.js';

export const USER = { userId: SEED_USER_ID };
/** Room for everything that a test does. */
export const manyCalls = () => createCallLimiter({ maxPerDay: 10_000 });
export const NOW = new Date('2026-02-20T12:00:00.000Z');

/** Most tests are about something else than consent, so the demo user has given it. */
export const agreeToShare = ({ db }: DatabaseConnection, userId = SEED_USER_ID): Promise<void> =>
  createRepositories(db).users.setMcpMetaConsent(userId, {
    grantedAt: NOW.toISOString(),
    version: MCP_META_CONSENT_VERSION,
  });

/** Services with everything that writes, publishes, syncs or costs money under watch. */
export function createWatchedServices({ db }: DatabaseConnection) {
  const ai = new MockAiProvider();
  const adapters = [new MockMetaAdapter(), new MockXAdapter()];
  const services: Services = createServices({
    repositories: createRepositories(db),
    adapters: createAdapterRegistry(adapters),
    ai,
    now: () => NOW,
  });
  const forbidden = [
    ...adapters.flatMap((adapter) => [
      vi.spyOn(adapter, 'postReply'),
      vi.spyOn(adapter, 'fetchPosts'),
      vi.spyOn(adapter, 'fetchComments'),
    ]),
    vi.spyOn(ai, 'generateBriefing'),
    vi.spyOn(ai, 'generateRepurposeDrafts'),
    vi.spyOn(services.sync, 'sync'),
    vi.spyOn(services.briefings, 'generateBriefing'),
    vi.spyOn(services.briefings, 'generateScheduledBriefing'),
    vi.spyOn(services.briefings, 'repurposeContent'),
    vi.spyOn(services.feed, 'triagePost'),
    vi.spyOn(services.comments, 'replyToPost'),
    vi.spyOn(services.crm, 'createContact'),
    vi.spyOn(services.crm, 'updateContact'),
    vi.spyOn(services.crm, 'deleteContact'),
    vi.spyOn(services.crm, 'recordInteraction'),
    vi.spyOn(services.crm, 'completeFollowUp'),
  ];
  return { services, forbidden };
}
