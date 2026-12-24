/** Runs the API locally, on mock adapters unless ADAPTER_MODE=live. Start it with `pnpm dev`. */
import { createServer } from 'node:net';
import { createFetchClient, VaultError } from '@social-crm/core';
import {
  createDatabase,
  DatabaseInUseError,
  createRepositories,
  ensureLocalUser,
  openLocalDatabase,
  SEED_USER_ID,
  seedDatabase,
  type DatabaseConnection,
} from '@social-crm/db';
import { ConfigError, readConfig, type Config } from './config.js';
import { createRuntime } from './runtime.js';
import { startScheduler, type Scheduler } from './scheduler.js';
import { buildServer } from './server.js';

/** Long answers take a while to write. */
const AI_TIMEOUT_MS = 120_000;

/** Fails if the port is taken, before a second copy can open the same PGlite directory. */
function assertPortFree(port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
      .once('error', reject)
      .listen(port, host, () => probe.close(() => resolve()));
  });
}

async function openDatabase({ database, platforms }: Config): Promise<DatabaseConnection> {
  const connection =
    database.kind === 'postgres'
      ? createDatabase(database.url)
      : await openLocalDatabase(database.dataDir);
  // Demo data is only for the mock platforms, and only in the built-in database.
  if (platforms.mode === 'live') await ensureLocalUser(connection.db);
  else if (database.kind === 'pglite') await seedDatabase(connection.db);
  return connection;
}

/** Exits with only the message of a problem that the user can solve. */
function explain(error: unknown): never {
  const isExpected =
    error instanceof ConfigError ||
    error instanceof VaultError ||
    error instanceof DatabaseInUseError;
  if (!isExpected) throw error;
  console.error(`Can't start the API: ${error.message}`);
  process.exit(1);
}

function loadConfig(): Config {
  try {
    return readConfig(process.env);
  } catch (error) {
    return explain(error);
  }
}

/** Hosts of login callbacks that arrive through a tunnel instead of localhost. */
const callbackHostsOf = ({ platforms }: Config): string[] =>
  platforms.mode === 'live'
    ? Object.values(platforms.oauth).map((client) => new URL(client.redirectUri).hostname)
    : [];

const config = loadConfig();
// Listening everywhere can work even while another program has the port on localhost.
for (const host of new Set(['localhost', config.host])) await assertPortFree(config.port, host);
const { db, close } = await openDatabase(config).catch(explain);

const reportError = (error: unknown) => app.log.error({ err: error }, 'Background work failed');
const services = createRuntime({
  config,
  repositories: createRepositories(db),
  http: createFetchClient(),
  aiHttp: createFetchClient({ timeoutMs: AI_TIMEOUT_MS }),
  reportError,
});
const app = await buildServer({
  services,
  userId: SEED_USER_ID,
  allowedOrigins: config.allowedOrigins,
  callbackHosts: callbackHostsOf(config),
  mobileToken: config.mobileToken,
  allowAndroidEmulator: config.allowAndroidEmulator,
  log: process.stdout,
});
app.addHook('onClose', close);
let scheduler: Scheduler | undefined;
// Fastify runs these last to first, so the database closes after this. It takes no more hooks
// once it listens, which is when the scheduler starts.
app.addHook('onClose', () => scheduler?.stop());

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.close().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error(error);
        process.exit(1);
      },
    );
  });
}

await app.listen({ port: config.port, host: config.host });
if (config.briefingSchedule.enabled) {
  scheduler = startScheduler({
    run: () => services.briefings.generateScheduledBriefing({ userId: SEED_USER_ID }),
    reportError,
  });
}
const source =
  config.database.kind === 'pglite' ? `PGlite in ${config.database.dataDir}` : 'DATABASE_URL';
console.log(
  `API ready at http://${config.host}:${config.port} (${config.platforms.mode} mode, ${config.ai.provider} AI, database: ${source})`,
);
