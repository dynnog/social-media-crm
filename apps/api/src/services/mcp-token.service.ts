import { createHash, randomBytes } from 'node:crypto';
import {
  ConflictError,
  createMcpTokenInputSchema,
  listMcpTokensInputSchema,
  MAX_MCP_TOKENS,
  MCP_TOKEN_PREFIX,
  NotFoundError,
  revokeMcpTokenInputSchema,
  type CreateMcpTokenInput,
  type ListMcpTokensInput,
  type McpToken,
  type McpTokenRepository,
  type NewMcpToken,
  type RevokeMcpTokenInput,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';

const TOKEN = new RegExp(`^${MCP_TOKEN_PREFIX}[\\w-]{43}$`);
const SHOWN_CHARACTERS = MCP_TOKEN_PREFIX.length + 4;

/** Tokens with which a user's AI agents read their CRM through the MCP server. */
export interface McpTokenService {
  /** With those that were revoked, newest first. */
  listTokens(input: ListMcpTokensInput): Promise<McpToken[]>;
  /** The only time that the token itself is returned. Only its hash is stored. */
  createToken(input: CreateMcpTokenInput): Promise<NewMcpToken>;
  /** Stops a token from working at once. Rejects with `NotFoundError` if the user has none such. */
  revokeToken(input: RevokeMcpTokenInput): Promise<void>;
  /** Whose token this is. `null` if it is not one, or was revoked. */
  findOwner(token: string): Promise<string | null>;
}

/** Not slowed down, unlike for passwords: nobody can guess 256 random bits anyway. */
const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

export function createMcpTokenService(deps: {
  tokens: McpTokenRepository;
  /** False on a personal installation, whose MCP server has the `MCP_AUTH_TOKEN`. */
  hasTokens: boolean;
}): McpTokenService {
  const { tokens } = deps;
  return {
    async listTokens(input) {
      const { userId } = parseInput(listMcpTokensInputSchema, input);
      return tokens.list(userId);
    },

    async createToken(input) {
      const { userId, label } = parseInput(createMcpTokenInputSchema, input);
      if (!deps.hasTokens) {
        throw new ConflictError('A personal installation has one token, MCP_AUTH_TOKEN in .env');
      }
      const token = `${MCP_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
      const prefix = token.slice(0, SHOWN_CHARACTERS);
      const saved = await tokens.create(
        { userId, label, prefix, tokenHash: hashOf(token) },
        MAX_MCP_TOKENS,
      );
      if (!saved) {
        throw new ConflictError(`You already have ${MAX_MCP_TOKENS} tokens. Revoke one first.`);
      }
      return { ...saved, token };
    },

    async revokeToken(input) {
      const { userId, tokenId } = parseInput(revokeMcpTokenInputSchema, input);
      if (!(await tokens.revoke(userId, tokenId))) throw new NotFoundError('token', tokenId);
    },

    async findOwner(token) {
      // Looked up by its hash, so the time this takes says nothing about other tokens.
      return TOKEN.test(token) ? tokens.findOwner(hashOf(token)) : null;
    },
  };
}
