import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  completeFollowUp,
  deleteContact,
  fetchComments,
  fetchContact,
  recordInteraction,
  revokeMcpToken,
  sendReply,
  triagePost,
  updateContact,
} from '../src/lib/api-client';

const paths: string[] = [];
beforeEach(() => {
  paths.length = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    paths.push(new URL(url).pathname);
    return Response.json({}, { status: 404 });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('ids in addresses', () => {
  // As it could come from a link that somebody was sent.
  const ID = '../posts/1?x=#y';
  const ENCODED = '..%2Fposts%2F1%3Fx%3D%23y';
  const reply = { connectedAccountId: 'a', parentCommentId: null, body: 'Hi' };

  it.each<[string, () => Promise<unknown>, string]>([
    ['fetchContact', () => fetchContact(ID), `/api/contacts/${ENCODED}`],
    ['updateContact', () => updateContact(ID, {}), `/api/contacts/${ENCODED}`],
    ['deleteContact', () => deleteContact(ID), `/api/contacts/${ENCODED}`],
    ['recordInteraction', () => recordInteraction(ID), `/api/contacts/${ENCODED}/interactions`],
    ['completeFollowUp', () => completeFollowUp(ID), `/api/contacts/${ENCODED}/follow-up/complete`],
    ['triagePost', () => triagePost(ID), `/api/posts/${ENCODED}/triage`],
    ['fetchComments', () => fetchComments(ID, null), `/api/posts/${ENCODED}/comments`],
    ['sendReply', () => sendReply(ID, reply, 'key'), `/api/posts/${ENCODED}/replies`],
    ['revokeMcpToken', () => revokeMcpToken(ID), `/api/mcp/tokens/${ENCODED}`],
  ])('cannot lead %s to another one', async (_name, send, path) => {
    await expect(send()).rejects.toThrow();
    expect(paths).toEqual([path]);
  });
});
