import { createServices } from '@social-crm/api';
import { bearerTokenOf, createBearerCheck } from '@social-crm/api/access-token';
import { createAdapterRegistry, redactSecrets } from '@social-crm/core';
import {
  createRepositories,
  DatabaseInUseError,
  DatabaseNotReadyError,
  openReadOnlyDatabase,
  SEED_USER_ID,
} from '@social-crm/db';
import { createCallLimiter } from './call-limiter.js';
import { ConfigError, type McpConfig } from './config.js';
import { createMcpServer } from './index.js';

/** The only way this app writes anything: stdout belongs to the protocol. */
export function log(message: string): void {
  process.stderr.write(`[social-crm mcp] ${redactSecrets(message)}\n`);
}

export function reportError(error: unknown): void {
  log(error instanceof Error ? (error.stack ?? error.message) : 'Unknown error');
}

/** Exits with only the message of a problem that the user can solve, or else with everything. */
export function abort(error: unknown): never {
  const isExpected =
    error instanceof ConfigError ||
    error instanceof DatabaseInUseError ||
    error instanceof DatabaseNotReadyError;
  if (isExpected) log(`Can't start: ${error.message}`);
  else reportError(error);
  process.exit(1);
}

/**
 * Opens the database without being able to change it. The services get no platforms and
 * only the mock AI, so there is nothing here that could publish or cost money.
 */
export async function openCrm(config: McpConfig) {
  const { database, isMultiUser, allowPrivateNotes, maxCallsPerDay } = config;
  const { db, close } = await openReadOnlyDatabase(database);
  const services = createServices({
    repositories: createRepositories(db),
    adapters: createAdapterRegistry([]),
    multiUser: isMultiUser ? {} : undefined,
    reportError,
  });
  const countCall = createCallLimiter({ maxPerDay: maxCallsPerDay });
  return {
    /** The one user of a personal installation. */
    localUserId: SEED_USER_ID,
    createMcpServer: (userId: string) =>
      createMcpServer({ services, userId, allowPrivateNotes, countCall, reportError }),
    /** With an `authToken`, whoever has it is the one user. Without, users have their own tokens. */
    createAuthenticator(authToken: string | null) {
      if (authToken !== null) {
        const isValid = createBearerCheck(authToken);
        return async (authorization: string | undefined) =>
          isValid(authorization) ? SEED_USER_ID : null;
      }
      return async (authorization: string | undefined) => {
        const token = bearerTokenOf(authorization);
        return token === undefined ? null : services.mcpTokens.findOwner(token);
      };
    },
    close,
  };
}

/** Runs `stop` once and exits, on Ctrl+C or when told to stop. Returns the same for other reasons. */
export function onShutdown(stop: () => Promise<void>): () => void {
  let isStopping = false;
  const shutdown = () => {
    if (isStopping) return;
    isStopping = true;
    stop().then(() => process.exit(0), abort);
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, shutdown);
  return shutdown;
}
