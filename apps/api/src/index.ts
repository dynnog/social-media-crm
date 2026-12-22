import type { AdapterRegistry, Repositories } from '@social-crm/core';
import { createAccountService, type AccountService } from './services/account.service.js';
import { createCommentService, type CommentService } from './services/comment.service.js';
import { createCrmService, type CrmService } from './services/crm.service.js';
import { createFeedService, type FeedService } from './services/feed.service.js';

export type { AccountService, CommentService, CrmService, FeedService };

export interface Services {
  accounts: AccountService;
  feed: FeedService;
  comments: CommentService;
  crm: CrmService;
}

/**
 * Single entry point for every client: the REST server and the MCP server both
 * call this. Deliberately free of HTTP imports; the server is in `server.ts`.
 */
export function createServices(deps: {
  repositories: Repositories;
  adapters: AdapterRegistry;
}): Services {
  const { accounts, posts, comments, contacts } = deps.repositories;
  return {
    accounts: createAccountService({ accounts }),
    feed: createFeedService({ posts }),
    comments: createCommentService({ accounts, posts, comments, adapters: deps.adapters }),
    crm: createCrmService({ contacts }),
  };
}
