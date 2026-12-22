/** Runs the API locally, on mock adapters. Start it with `pnpm dev`. */
import { createServer } from 'node:net';
import { createAdapterRegistry, MockMetaAdapter, MockXAdapter } from '@social-crm/core';
import {
  createDatabase,
  createRepositories,
  openLocalDatabase,
  SEED_USER_ID,
  seedDatabase,
  type DatabaseConnection,
} from '@social-crm/db';
import { readConfig, type Config } from './config.js';
import { createServices } from './index.js';
import { buildServer } from './server.js';

// There is no login yet, so never listen on a network interface.
const HOST = 'localhost';

/** Fails if the port is taken, before a second copy can open the same PGlite directory. */
function assertPortFree(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
      .once('error', reject)
      .listen(port, HOST, () => probe.close(() => resolve()));
  });
}

async function openDatabase(database: Config['database']): Promise<DatabaseConnection> {
  if (database.kind === 'postgres') return createDatabase(database.url);
  const connection = await openLocalDatabase(database.dataDir);
  await seedDatabase(connection.db);
  return connection;
}

const config = readConfig(process.env);
await assertPortFree(config.port);
const { db, close } = await openDatabase(config.database);

const now = () => new Date();
const app = await buildServer({
  services: createServices({
    repositories: createRepositories(db),
    adapters: createAdapterRegistry([new MockMetaAdapter({ now }), new MockXAdapter({ now })]),
  }),
  userId: SEED_USER_ID,
  allowedOrigins: config.allowedOrigins,
  logger: { level: 'warn' },
});
app.addHook('onClose', close);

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

await app.listen({ port: config.port, host: HOST });
const source =
  config.database.kind === 'pglite' ? `PGlite in ${config.database.dataDir}` : 'DATABASE_URL';
console.log(`API ready at http://${HOST}:${config.port} (database: ${source})`);
