import {
  ConfigError,
  optional,
  parseEnv,
  portSchema,
  readDatabaseConfig,
  type DatabaseTarget,
  type RawEnv,
} from '@social-crm/api/config';
import { z } from 'zod';
import { hostnameOf } from './http-server.js';

export { ConfigError };

const MIN_TOKEN_LENGTH = 32;
/** Far below any random token of that length, but catches `xxxx…` and the like. */
const MIN_DISTINCT_CHARACTERS = 8;

const CREATE_TOKEN =
  'Create one with: node -p "require(\'crypto\').randomBytes(32).toString(\'hex\')"';

const envSchema = z.object({
  MCP_ALLOW_PRIVATE_NOTES: optional
    .pipe(z.enum(['true', 'false']).default('false'))
    .transform((value) => value === 'true'),
});

const httpEnvSchema = envSchema.extend({
  MCP_AUTH_TOKEN: optional.pipe(
    z
      .string({ error: `is required for the HTTP server. ${CREATE_TOKEN}` })
      .regex(/^[\w.~+/=-]*$/, 'must only have letters, digits and . _ ~ + / = -')
      .refine(
        (token) =>
          token.length >= MIN_TOKEN_LENGTH && new Set(token).size >= MIN_DISTINCT_CHARACTERS,
        `must be random and have at least ${MIN_TOKEN_LENGTH} characters. ${CREATE_TOKEN}`,
      ),
  ),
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

/** Has no access to tokens of platforms or AI providers: nothing here needs them. */
export interface McpConfig {
  database: DatabaseTarget;
  allowPrivateNotes: boolean;
}

export interface McpHttpConfig extends McpConfig {
  authToken: string;
  host: string;
  port: number;
  allowedHosts: string[];
}

export function readStdioConfig(env: RawEnv): McpConfig {
  return {
    database: readDatabaseConfig(env),
    allowPrivateNotes: parseEnv(envSchema, env).MCP_ALLOW_PRIVATE_NOTES,
  };
}

/** Throws `ConfigError` without a strong token. */
export function readHttpConfig(env: RawEnv): McpHttpConfig {
  const parsed = parseEnv(httpEnvSchema, env);
  return {
    ...readStdioConfig(env),
    authToken: parsed.MCP_AUTH_TOKEN,
    host: parsed.MCP_HOST,
    port: parsed.MCP_PORT,
    allowedHosts: parsed.MCP_ALLOWED_HOSTS,
  };
}
