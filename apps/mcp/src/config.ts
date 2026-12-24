import { CREATE_TOKEN, strongTokenSchema } from '@social-crm/api/access-token';
import {
  ConfigError,
  optional,
  parseEnv,
  portSchema,
  readAuthMode,
  readDatabaseConfig,
  type DatabaseTarget,
  type RawEnv,
} from '@social-crm/api/config';
import { z } from 'zod';
import { hostnameOf } from './http-server.js';

export { ConfigError };

const envSchema = z.object({
  MCP_ALLOW_PRIVATE_NOTES: optional
    .pipe(z.enum(['true', 'false']).default('false'))
    .transform((value) => value === 'true'),
  MCP_MAX_CALLS_PER_DAY: optional
    .transform((value) => Number(value ?? 1_000))
    .pipe(z.int('must be a whole number').nonnegative()),
});

const httpEnvSchema = envSchema.extend({
  MCP_AUTH_TOKEN: optional,
  MCP_HOST: optional.pipe(z.string().default('127.0.0.1')),
  MCP_PORT: optional.transform((port) => port ?? '4100').pipe(portSchema),
  MCP_ALLOWED_HOSTS: optional
    .transform((hosts) => (hosts ? hosts.split(',').map((host) => host.trim()) : []))
    .pipe(
      z.array(
        z
          .string()
          .refine(
            (host) => hostnameOf(host) === host.toLowerCase(),
            'must be host names such as crm.example.com, without https://, port or path',
          ),
      ),
    ),
});

const authTokenSchema = z.object({
  MCP_AUTH_TOKEN: optional.pipe(
    strongTokenSchema(`is required for the HTTP server. ${CREATE_TOKEN}`),
  ),
});

/** Where Supabase's pooler hands every transaction to another connection. */
const TRANSACTION_POOLER_PORT = '6543';

/** Has no access to tokens of platforms or AI providers: nothing here needs them. */
export interface McpConfig {
  database: DatabaseTarget;
  /** Whether each user has tokens and a plan of their own. */
  isMultiUser: boolean;
  allowPrivateNotes: boolean;
  /** Tool calls and resources together, for all agents and each UTC day. Plans have their own. */
  maxCallsPerDay: number;
}

export interface McpHttpConfig extends McpConfig {
  /** `null` where each user makes their own tokens in the app. */
  authToken: string | null;
  host: string;
  port: number;
  allowedHosts: string[];
}

/** Connections must keep their settings, because one of them is what makes them read-only. */
function readDatabase(env: RawEnv): DatabaseTarget {
  const database = readDatabaseConfig(env, { keepsSettings: true });
  if (database.kind === 'postgres' && new URL(database.url).port === TRANSACTION_POOLER_PORT) {
    throw new ConfigError(
      'The MCP server cannot use the transaction pooler (port 6543), because it would not stay read-only. ' +
        'Set DATABASE_DIRECT_URL to a direct or session connection (port 5432).',
    );
  }
  return database;
}

export function readStdioConfig(env: RawEnv): McpConfig {
  if (readAuthMode(env) !== 'local') {
    throw new ConfigError(
      'MCP over stdio is only for AUTH_MODE=local, because it cannot tell whose data to show. Use `pnpm mcp:http`.',
    );
  }
  const parsed = parseEnv(envSchema, env);
  return {
    database: readDatabase(env),
    isMultiUser: false,
    allowPrivateNotes: parsed.MCP_ALLOW_PRIVATE_NOTES,
    maxCallsPerDay: parsed.MCP_MAX_CALLS_PER_DAY,
  };
}

/** Throws `ConfigError` without a strong token, unless each user has their own. */
export function readHttpConfig(env: RawEnv): McpHttpConfig {
  const isMultiUser = readAuthMode(env) !== 'local';
  const parsed = parseEnv(httpEnvSchema, env);
  if (isMultiUser && parsed.MCP_ALLOW_PRIVATE_NOTES) {
    throw new ConfigError(
      'MCP_ALLOW_PRIVATE_NOTES=true is only for AUTH_MODE=local: it would show the notes of every user.',
    );
  }
  if (isMultiUser && parsed.MCP_AUTH_TOKEN) {
    throw new ConfigError(
      'MCP_AUTH_TOKEN is only for AUTH_MODE=local. With supabase, users make their own tokens. Remove it.',
    );
  }
  return {
    database: readDatabase(env),
    isMultiUser,
    allowPrivateNotes: parsed.MCP_ALLOW_PRIVATE_NOTES,
    maxCallsPerDay: parsed.MCP_MAX_CALLS_PER_DAY,
    authToken: isMultiUser ? null : parseEnv(authTokenSchema, env).MCP_AUTH_TOKEN,
    host: parsed.MCP_HOST,
    port: parsed.MCP_PORT,
    allowedHosts: parsed.MCP_ALLOWED_HOSTS,
  };
}
