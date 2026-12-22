# Social Media CRM

A cross-platform CRM for creators: one feed, one reply box and one contact list across
their social accounts, with AI briefings and an MCP server planned. Personal use first.

## Non-negotiable rules

- **Official APIs only.** No scraping, browser automation (Playwright, Puppeteer), or
  cookie/session wrappers, even as a fallback.
- **No plaintext secrets.** Tokens are stored only as ciphertext in the `encrypted_*` columns.
  Encryption must exist before anything writes them. Never commit `.env`. Never return tokens
  from a service: `ConnectedAccount` leaves them out on purpose.
- **Owner approval is required** to push, merge, deploy, publish, or change production systems
  or existing user data.
- **Strict TypeScript.** No `any`, no `@ts-ignore` / `@ts-expect-error`, no disabled lint rules.
- **Report honestly.** Never claim a check passed without running it.

## Layout

| Path | Contents | May import |
| --- | --- | --- |
| `packages/core` | Domain types, Zod schemas, errors, reply policy, `PlatformAdapter`, repository ports, mock adapters. Runs anywhere: no Node APIs. | nothing internal |
| `packages/db` | Drizzle schema, migrations, Postgres and PGlite clients, repository implementations, seed | `core` |
| `apps/api` | Business logic in `src/services`; Fastify server in `src/server.ts`; local entry point `src/dev.ts` | `core` (`db` only in `dev.ts` and tests) |
| `apps/web` | Next.js app: feed, filters, comment drawer. Talks to `apps/api` over HTTP. | `core` |

Planned, not started: `apps/desktop` (Tauri), `apps/mobile` (Expo), `apps/mcp`. Clients use the
HTTP API or call `createServices()` from `apps/api`; none reimplement its logic.

**Route handlers hold no logic.** They turn a request into service input, call one service method
and return the result. Rules, pagination and ownership checks belong in `src/services`, so MCP
gets them too. `src/index.ts` must not import Fastify.

## Commands

Needs Node >= 22.12 and pnpm.

```sh
pnpm install
pnpm dev            # API on http://localhost:4000, web on http://localhost:3000
pnpm typecheck      # also: pnpm -r typecheck
pnpm test           # needs neither Docker nor a build
pnpm build

pnpm db:generate --name=<change>   # after editing packages/db/src/schema.ts
```

### Local database

`pnpm dev` needs no Docker and no `.env`. Without `DATABASE_URL` (or with `USE_PGLITE=true`) the
API keeps a PGlite database in `.data/pglite`, and migrates and seeds it on every start. Your
replies and edits are kept. To start over, stop the server and delete `.data`. Only one process
may open that directory at a time.

To use Postgres instead, copy `.env.example` to `.env`, uncomment `DATABASE_URL`, then run
`pnpm db:up`, `pnpm db:migrate` and `pnpm db:seed`. The API does not migrate or seed Postgres.

The web app uses the built output of `packages/core`, so restart `pnpm dev` after editing it.

Run one package's tests with `pnpm --filter @social-crm/db test`.

## Conventions

- **Naming:** camelCase in TypeScript, snake_case in SQL (`feedSourceType` ↔ `feed_source_type`).
- **Timestamps** are UTC ISO strings with exactly three decimals outside `packages/db`, so string
  order is time order. Columns are `timestamptz(3)`; more precision would break cursors.
- **Pagination** is keyset, on `(timestamp, id)`. Feeds sort `published_at DESC, id DESC`. Use
  `decodeCursor` and `toPage`; never use `OFFSET`.
- **Indexes for descending sorts** are declared ascending and scanned backwards. Drizzle's
  `.desc()` emits `NULLS LAST`, which `ORDER BY ... DESC` cannot use.
- **Errors:** expected failures extend `DomainError` and have a stable `code`.
  `apps/api/src/http-errors.ts` is the only place that maps them to HTTP statuses.
- **No login yet:** the API acts as the seeded user, so both servers listen on localhost only.
  Do not expose them before authentication exists.
- **Services** take plain JSON, validate it with a Zod schema from `core`, and return plain JSON.
- **User isolation:** every repository lookup takes `userId`. Another user's record is reported as
  not found.
- **Ids** of ingested records come from `stableId()`, so fetching again never duplicates.
- **Migrations:** never edit one that has been applied. A test fails if the schema changes
  without a migration.
- **Tests** use PGlite (Postgres compiled to WASM), not a mocked database.

## Platform rules

| Source | Every platform |
| --- | --- |
| `owned`, `mention` | `inline_api` |
| `watchlist` | `deep_link_only` |

`replyCapabilityFor()` in `packages/core/src/reply-policy.ts` is the only place this is decided.

- Replying to a `deep_link_only` post throws `ReplyNotSupportedError` with the post's
  `externalUrl` and `manualReplyUrl`, before any network call. The API returns it as a 422.
- Meta replies must come from the account the post was fetched through.
- **ADR-001 amendment:** X watchlist posts are link-only, because X's self-serve API only accepts
  replies to your own posts or to authors who mentioned or quoted you
  ([changelog](https://docs.x.com/updates/changelog)). `buildXReplyIntentUrl()` makes the
  `https://x.com/intent/tweet` link, which can carry a draft. Other platforms' links cannot.
- Replies are sent from the post's own `connectedAccountId`. The web app offers no other choice.
- `youtube` and `twitch` are valid `Platform` values with no adapter yet.
- **To add a platform:** implement `PlatformAdapter`, register it with `createAdapterRegistry`,
  and add contract tests like `packages/core/test/mock-x.adapter.test.ts`.
