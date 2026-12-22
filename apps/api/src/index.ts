import type { AdapterRegistry, Repositories } from '@social-crm/core';
import { createCommentService, type CommentService } from './services/comment.service.js';
import { createCrmService, type CrmService } from './services/crm.service.js';
import { createFeedService, type FeedService } from './services/feed.service.js';

export type { CommentService, CrmService, FeedService };

export interface Services {
  feed: FeedService;
  comments: CommentService;
  crm: CrmService;
}

/** Single entry point for every client: REST routes and the MCP server both call this. */
export function createServices(deps: {
  repositories: Repositories;
  adapters: AdapterRegistry;
}): Services {
  const { accounts, posts, comments, contacts } = deps.repositories;
  return {
    feed: createFeedService({ posts }),
    comments: createCommentService({ accounts, posts, comments, adapters: deps.adapters }),
    crm: createCrmService({ contacts }),
  };
}
