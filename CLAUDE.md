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
| `packages/core` | Domain types, Zod schemas, errors, `PlatformAdapter`, repository ports, mock adapters. Runs anywhere: no Node APIs. | nothing internal |
| `packages/db` | Drizzle schema, migrations, client, repository implementations, seed | `core` |
| `apps/api` | Business logic in `src/services`. No HTTP framework. | `core` (`db` in tests only) |

Planned, not started: `apps/web` (Next.js), `apps/desktop` (Tauri), `apps/mobile` (Expo),
`apps/mcp`. All of them call `createServices()` from `apps/api`; none reimplement its logic.

## Commands

Needs Node >= 22.12 and pnpm.

```sh
pnpm install
pnpm typecheck      # also: pnpm -r typecheck
pnpm test           # needs neither Docker nor a build
pnpm build

cp .env.example .env
pnpm db:up          # Postgres 16 in Docker
pnpm db:migrate
pnpm db:seed        # safe to repeat
pnpm db:generate --name=<change>   # after editing packages/db/src/schema.ts
```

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
- **Services** take plain JSON, validate it with a Zod schema from `core`, and return plain JSON.
- **User isolation:** every repository lookup takes `userId`. Another user's record is reported as
  not found.
- **Ids** of ingested records come from `stableId()`, so fetching again never duplicates.
- **Migrations:** never edit one that has been applied. A test fails if the schema changes
  without a migration.
- **Tests** use PGlite (Postgres compiled to WASM), not a mocked database.

## Platform rules

| Source | Instagram, Facebook, Threads | X |
| --- | --- | --- |
| `owned`, `mention` | `inline_api` | `inline_api` |
| `watchlist` | `deep_link_only` | `inline_api` (see below) |

- Replying to a `deep_link_only` post throws `ReplyNotSupportedError` with the post's
  `externalUrl`, before any network call.
- Meta replies must come from the account the post was fetched through.
- X on self-serve API plans only accepts replies to authors who mentioned or quoted the replying
  account ([changelog](https://docs.x.com/updates/changelog)). Decide how to handle this before
  building the live X adapter; the mock follows the Milestone 1 decision.
- `youtube` and `twitch` are valid `Platform` values with no adapter yet.
- **To add a platform:** implement `PlatformAdapter`, register it with `createAdapterRegistry`,
  and add contract tests like `packages/core/test/mock-x.adapter.test.ts`.
