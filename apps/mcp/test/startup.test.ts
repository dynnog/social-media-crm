import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { countRows, openLocalDatabase, openReadOnlyDatabase, seedDatabase } from '@social-crm/db';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openCrm } from '../src/startup.js';

const folder = mkdtempSync(join(tmpdir(), 'mcp-startup-'));
const database = { kind: 'pglite', dataDir: join(folder, 'pglite') } as const;

beforeAll(async () => {
  const { db, close } = await openLocalDatabase(database.dataDir);
  await seedDatabase(db);
  await close();
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** What the database holds, and whether it takes changes when opened as this app does. */
async function inspect() {
  const { db, close } = await openReadOnlyDatabase(database);
  const readOnly = JSON.stringify(await db.execute('show default_transaction_read_only'));
  const result = { rows: await countRows(db), readOnly };
  await close();
  return result;
}

it('limits the calls of all connections together, in a database that stays read-only', async () => {
  const before = await inspect();
  expect(before.readOnly).toContain('"default_transaction_read_only":"on"');

  const crm = await openCrm({
    database,
    isMultiUser: false,
    allowPrivateNotes: false,
    maxCallsPerDay: 2,
  });
  const callFrom = async () => {
    const client = new Client({ name: 'test', version: '1' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await crm.createMcpServer(crm.localUserId).connect(serverSide);
    await client.connect(clientSide);
    const { isError = false } = await client.callTool({ name: 'get_master_feed', arguments: {} });
    await client.close();
    return isError;
  };
  expect([await callFrom(), await callFrom(), await callFrom()]).toEqual([false, false, true]);
  await crm.close();

  expect(await inspect()).toEqual(before);
});
