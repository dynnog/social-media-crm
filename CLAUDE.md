# Social Media CRM

A cross-platform CRM for creators: one feed, one reply box and one contact list across
their social accounts, with AI briefings and a read-only MCP server. It runs for one person on
their own computer, or for many who sign in (see "Local or multi-user").

## Non-negotiable rules

- **Official APIs only.** No scraping, browser automation (Playwright, Puppeteer), or
  cookie/session wrappers, even as a fallback.
- **No plaintext secrets.** Tokens are stored only as ciphertext in the `encrypted_*` columns.
  Only `credential-store.ts` turns them into plaintext, through the `TokenVault`. Never commit
  `.env`. Never return tokens from a service: `ConnectedAccount` leaves them out on purpose.
  Never put a URL, request or response body in an error or log: Meta puts tokens in URLs. Pass
  upstream text through `redactSecrets()`.
- **`public` and `auth` belong to other apps.** On Postgres, everything of ours is in the schema
  `social_crm`. Never create, change or read anything elsewhere, not even a trigger or a foreign
  key. Never run migrations or tests against a remote database without the owner's approval.
- **Everything belongs to one user.** Every repository method takes the `userId` and must find or
  change nothing of anyone else's.
- **Owner approval is required** to push, merge, deploy, publish, or change production systems
  or existing user data.
- **Strict TypeScript.** No `any`, no `@ts-ignore` / `@ts-expect-error`, no disabled lint rules.
- **Report honestly.** Never claim a check passed without running it.

## Layout

| Path | Contents | May import |
| --- | --- | --- |
| `packages/core` | Domain types, Zod schemas, errors, reply policy, pipelines, AI providers, token vault, OAuth logins, `PlatformAdapter`, repository ports, mock and live adapters. Runs anywhere: web APIs such as `fetch` and `crypto.subtle` only, no Node APIs. | nothing internal |
| `packages/db` | Drizzle schema, migrations, Postgres and PGlite clients, repository implementations, seed | `core` |
| `apps/api` | Business logic in `src/services`; `src/runtime.ts` builds the services from the config; Fastify server in `src/server.ts`; local entry point `src/dev.ts`, which also starts `src/scheduler.ts` | `core` (`db` only in `dev.ts` and tests) |
| `apps/mcp` | Read-only MCP server for agents, over stdio (`src/stdio.ts`) and HTTP (`src/http.ts`) | `core`, `api` (`db` only in `startup.ts` and tests) |
| `apps/web` | Next.js app: feed (`/`) with comments, accounts and sync, contacts (`/contacts`) as a list or a pipeline board, and AI briefings and drafts (`/briefings`). Talks to `apps/api` over HTTP. | `core` |
| `apps/mobile` | Expo app for iOS and Android: feed with replies, contacts, briefings, settings. Talks to `apps/api` over HTTP. | `core/client` |
| `apps/desktop` | Tauri v2 window around `apps/web`, with notifications and a companion browser window. Rust only, in `src-tauri`. | nothing |

Clients use the HTTP API or call `createServices()` or `createRuntime()` from `apps/api`; none
reimplement its logic.

**Route handlers hold no logic.** They turn a request into service input, call one service method
and return the result. Rules, pagination and ownership checks belong in `src/services`, so MCP
gets them too. `src/index.ts` and `src/runtime.ts` must not import Fastify.

## Commands

Needs Node >= 22.12 and pnpm. `apps/mobile` needs Node 22.13, or 24.3 and later. `apps/desktop` also
needs Rust and, on Windows, the MSVC build tools and WebView2. Without Rust, add
`--filter=!@social-crm/desktop` to typecheck, test and build.

```sh
pnpm install
pnpm dev            # API on http://localhost:4000, web on http://localhost:3000
pnpm typecheck      # also: pnpm -r typecheck
pnpm test           # needs neither Docker nor a build
pnpm build
pnpm mcp:http       # MCP on http://127.0.0.1:4100/mcp, needs MCP_AUTH_TOKEN
pnpm desktop:dev    # desktop app, while `pnpm dev` runs in another terminal
pnpm mobile:dev     # Expo, while `pnpm dev` runs in another terminal
pnpm desktop:build  # its program and installers, in apps/desktop/src-tauri/target/release

pnpm db:generate --name=<change>   # after editing packages/db/src/schema.ts
```

### Local or multi-user

`AUTH_MODE` is `local` unless set to `supabase`.

| | `local` | `supabase` |
| --- | --- | --- |
| Who | The seeded user, from this computer or with `MOBILE_API_TOKEN` | Anybody with an Ura account, by their access token |
| Limits | The settings in `.env` | Their plan, see "Plans and payments" |
| MCP | stdio, or HTTP with `MCP_AUTH_TOKEN` | HTTP only, with tokens that users make |
| PGlite directory | `.data/pglite`, `.data/pglite-live` | `.data/pglite-supabase` |

### Local database

`pnpm dev` needs no Docker and no `.env`. Without `DATABASE_URL` (or with `USE_PGLITE=true`) the
API keeps a PGlite database in `.data/pglite`, and migrates and seeds it on every start. Your
replies and edits are kept. To start over, stop the server and delete `.data`.

Only one process may open that directory at a time: PGlite does not notice a second one, and saved
data gets lost. `.data/pglite.lock` guards against that, so always open it through `packages/db`.
Stop `pnpm dev` before starting the MCP server, and the other way round, or use Postgres for both.

To use Postgres instead, copy `.env.example` to `.env`, uncomment `DATABASE_URL`, then run
`pnpm db:up`, `pnpm db:migrate` and `pnpm db:seed`. The API does not migrate or seed Postgres, and
does not start if it is out of date.

### Postgres, also at Supabase

- **Tables are made by `defineTables(schemaName)`** and reached through `tablesOf(db)`, so every query
  names its schema. PGlite uses `public`, because it has nobody else's tables. Never import a table
  from `schema.ts` outside of tests.
- **Migration files** name `"public"`. `migratePostgres()` puts `DB_SCHEMA` in its place in
  memory and leaves the files alone, because local databases have applied them. It refuses statements
  that then name any schema which `isOwnDatabaseSchema()` in `core` calls foreign, or that choose one
  with `schema` or `search_path`.
- **Row-level security** is on for every table, without policies. That shuts out Supabase's own API.
  Ours connects as the owner of the tables, whom it does not concern, so `userId` in every query is
  what keeps users apart.
- **`DATABASE_URL`** may be a transaction pooler, so nothing may depend on what an earlier query set
  on the connection. `DATABASE_DIRECT_URL` is for migrations and the MCP server.
- **`postgres-concurrency.test.ts`** needs a server with several connections. Set `POSTGRES_TEST_URL`.
  Without it, those tests are skipped, and only then.

The web and mobile apps use the built output of `packages/core`, so restart `pnpm dev` or
`pnpm mobile:dev` after editing it.

Run one package's tests with `pnpm --filter @social-crm/db test`.

## Signing in

With `AUTH_MODE=supabase`, every `/api` route needs `Authorization: Bearer <access token>`, except
login callbacks and the Stripe webhook. Those two check what they get themselves.

- **`createSupabaseVerifier()`** accepts ES256 and RS256 by the project's public keys. For projects that
  still use the shared secret (HS256), it asks Supabase, and only with `SUPABASE_PUBLISHABLE_KEY`. We
  never hold that secret. Anonymous users are refused.
- **The Ura account is shared** with other apps. A user is added here with their first request, by
  `users.provision()`, never by a trigger. `users.auth_user_id` is their id at Supabase. Their address
  is not stored: it can change, and is in each token.
- **Signing out** is always `scope: 'local'`. Anything else would end their sessions in every Ura app.
- **Connecting an account:** a callback cannot know who is signed in, so it sends the browser on to
  `/connect` with the code after the `#`, and the web app finishes with `POST .../complete`. Never
  finish by `state` alone: then somebody could have another person's account connected to theirs.
- **401 is not 503:** if Supabase cannot be reached, that says nothing about the token.
- **Web and mobile** remake the query client for each user, so that nobody sees what was loaded for
  somebody else. Both renew the session once after a 401.
- **Tokens of platforms** are encrypted for one user and account. In local mode, those from before
  that still open.

## Plans and payments

`packages/core/src/entitlements.ts` is the only place that says what a plan includes. `PlanService`
turns that into the limits of one user, and every service asks it. Never check a tier anywhere else.

| | Free | Creator | Business |
| --- | --- | --- | --- |
| Accounts, X accounts | 2, 0 | 5, 0 | 10, 1 |
| Contacts | 25 | Any number | Any number |
| Watched contacts | 5 | 50 | 250 |
| New briefings a day, drafts a month | 0, 0 | 1, 100 | 1, 200 |
| MCP | Unanswered comments, 50 calls a day | Everything, 1,000 | Everything, 5,000 |

- **Trial:** 14 days of Creator, without X and without a card. Then Free.
- **X Pack:** one more X account, with $5 a month of its own. Add-ons are sold together with a plan, or
  alone to those who already pay for one, never during the trial. They do nothing on Free.
- **After a smaller plan,** nothing is deleted. Accounts and watched contacts beyond the limit, counted
  from the oldest, are no longer synced or replied from. All contacts can still be read, changed and
  deleted, but nobody can be added until there are fewer than the limit.
- **Imports** add as many contacts as there is room for and report the rest as `overLimit`. They are
  refused only if there is no room at all.
- **`PlanLimitError`** (403, `PLAN_LIMIT_REACHED`, with `upgrade`) is for what a plan does not have.
  `QuotaExceededError` (429) is for what is used up for now.
- **Limits that count rows** (accounts, contacts, watched contacts, tokens) are checked inside the transaction
  that adds one, after `lockUser()`.
- **`BillingProvider`** has two implementations: Stripe, and a mock that sells nothing and grants
  nothing. A user can have several subscriptions, because Stripe cannot mix monthly and yearly prices.
- **Webhooks** only say that something happened. `handleWebhook()` asks Stripe how the subscription is
  now, so their order does not matter, and each event counts once. Other apps can use the same Stripe
  account: without one of our prices or `metadata.app`, an event is ignored.
- **Coming back from Stripe** proves nothing. Only the webhook changes a plan.
- **Return addresses** must be on one of the `WEB_ORIGINS`.
- **The mobile app** only shows the plan. The stores do not allow links to another way to pay.

## Mock and live mode

`ADAPTER_MODE` is `mock` unless set to `live`, even if credentials are present. Mock mode needs no
configuration and publishes nothing. Live mode refuses to start without `TOKEN_ENCRYPTION_KEY` and
uses its own database, `.data/pglite-live`. All settings are described in `.env.example`.

- **Tests never call a real platform.** Live adapters and logins take an `HttpClient`; tests pass
  `fakeHttp` from `packages/core/test/support`.
- **The feed reads only the database.** `SyncService` is the only thing that reads from platforms.
- **X costs money.** See "What X costs" below.
- **Watchlist window:** posts by watched accounts older than `WATCHLIST_WINDOW_DAYS` (3, from 1 to
  30) are not read, through `since` in `PostQuery`. X gets it as `start_time`, so it does not bill
  older posts. Meta cannot be asked, so the adapter drops them. Own posts and mentions have no window.
- **Watchlist:** contacts tagged `watchlist` are the accounts whose posts are read. The next sync
  picks up any change to them.
- **Logins:** `meta` (Instagram and Facebook), `threads` and `x` have separate app credentials.

## What X costs

X charges for each post and profile it returns, and for each reply. `X_COSTS` in
`packages/core/src/spending.ts` has the prices, for accounts that do not own the developer app.

- **Money is whole micro-USD** (`1_000_000` is $1). Never add up fractions of a dollar or cent.
- **Reserve first.** `LiveXAdapter` reserves the most a request can cost from the `SpendBudget`
  before sending it, and releases the rest. After a timeout it keeps it, because X may have billed.
- **Limits** are for each X account: `X_MAX_MONTHLY_SPEND_CENTS` (500, by UTC month) and
  `X_MAX_SYNC_SPEND_CENTS` (100, not for replies). Reaching one ends a sync with
  `budgetLimited: true`, keeping what was read. A reply fails with `SpendCapReachedError` (429).
- **Own posts are read once**, from `since_id` on, because `LiveXAdapter` has `fetchMetrics`. New
  comments on them are found by counting again: up to 5 posts from the last 3 days, each every 12
  hours at most (`REFRESH` in `sync.service.ts`). Meta is free, so there they are read every time.
- **Profiles** cost twice as much as posts. Never request `author_id` as an expansion: that buys the
  same people with every page. `ProfileCache` (`platform_profile_cache`) remembers them, for
  `X_PROFILE_CACHE_DAYS` (7) for authors, and for good to find a watched account by its id. It is
  public data and the one table that all users share.
- **Watchlist:** a sync reads the first `X_MAX_WATCHLIST_ACCOUNTS` (25) handles, and says so if there
  are more.
- **Links in replies** are refused with `ReplyLinkBlockedError` (422) before anything is recorded,
  unless `X_ALLOW_REPLY_LINKS=true`. `findLink()` also counts bare domains, as X does.
- **Following** can be imported once a month for each X account (429).

## Limits

`usage_ledger` counts whatever is limited for a day or month, through `UsageRepository.reserve()`,
which is atomic. `UsageMeter` lists the limits, and `DEFAULT_QUOTAS` in `apps/api/src/quotas.ts` has
their defaults. To add one, add a meter; it needs no migration. With `AUTH_MODE=supabase`, the user's
plan takes the place of the numbers below.

- **Briefings:** `MAX_MANUAL_BRIEFINGS_PER_DAY` (1), by `BRIEFING_TIMEZONE`, besides the morning one.
- **Drafts:** `MAX_AI_DRAFTS_PER_MONTH` (100). Each platform asked for is one draft, all or nothing.
- **What fails does not count:** if the AI or the import fails, it is given back.
- **Passing one** is a `QuotaExceededError` (429, `QUOTA_EXCEEDED`), before the AI or X is asked.
- **`GET /api/usage`** shows how much is left. The apps reload it after anything that counts.

## Replies are never posted twice

A reply is public and cannot be taken back, so `replyToPost` records each one in `reply_outbox`
under an idempotency key before sending it.

| Status | Meaning | A retry with the same key |
| --- | --- | --- |
| `pending` | Sent, result unknown | Refused with `ReplyOutcomeUnknownError` |
| `sent_upstream` | Published, not stored here yet | Stores it, does not send |
| `completed` | Published and stored | Returns it |
| `failed` | Definitely not published | Sends it |

In an adapter's `postReply`, any error after which the reply might be public (timeout, 5xx,
unreadable success) must be a `ReplyOutcomeUnknownError`. Every other `DomainError` promises that
nothing was published.

## Needs reply

`GET /api/feed?needsReply=true` lists posts with an `unansweredCount` above 0 and combines with
every other filter, such as `sinceDays` (1 to 365). Each feed page has `needsReplyCount`, the total
under the other filters.

- **The rule** is described at `FeedPost.unansweredCount` and implemented once, as `isUnanswered` in
  `packages/db/src/repositories.ts`. On `inline_api` posts it counts comments by other people,
  unless an own comment answers them directly, or was written later on the post itself or in the
  same thread. `deep_link_only` posts never need a reply.
- **`POST /api/posts/:postId/triage`** marks the comments stored so far as handled, in
  `unified_posts.last_triaged_at`. That is compared with when a comment was **stored**
  (`created_at`), not when it was written: sync can bring in a comment older than the user's last
  look, and it must not stay hidden. Both use the database's clock.
- **`GET /api/posts/:postId/comments`** names the contact behind each comment, and has the thread's
  `unansweredCount`.

## AI briefings and drafts

| Route | Does |
| --- | --- |
| `POST /api/briefings/generate` | Writes and stores a briefing now (201). 409 while one is being written, 429 once the day's are used up. |
| `GET /api/briefings` | Newest first, with `limit` and `cursor` |
| `GET /api/briefings/latest` | `{ "briefing": ... }`, or `null` in it if there is none |
| `POST /api/ai/repurpose` | Drafts for other platforms, from `sourcePostId` or from `title`, `contentOrTranscript` and `sourcePlatform`. Not stored. |

- **Draft only.** `BriefingService` gets no adapters, so it cannot publish or read from a platform.
  Keep it that way. Every briefing test checks that no adapter was called.
- **`AiProvider`** (`packages/core/src/ai/provider.ts`) only turns data into text. To add one,
  implement it, add its name to `AI_PROVIDER_NAMES`, and choose it in `config.ts` and `runtime.ts`.
- **`AI_PROVIDER`** is `mock` unless set to `anthropic`, even if there is a key. `anthropic` refuses
  to start without `ANTHROPIC_API_KEY`.
- **Facts and words are apart.** `briefing-context.ts` collects the facts (`context`) from the
  database, and the provider writes the `content` about them. Each note names its item by `ref`, and
  `groundBriefing()` drops notes about anything else. Links and numbers in the UI come from
  `context`. Lengths of drafts are counted by `finishDraft()`, never by the model.
- **Untrusted text** goes into a prompt only through `wrapUntrusted()`, which escapes it so that it
  cannot close its tag. Answers are checked with Zod. Send no ids, private notes or tokens.
- **Failures** are `AiProviderError`s. Never retry automatically: each attempt can cost money.
- **Morning briefing:** `generateScheduledBriefing()` decides whether one is due, and a unique index
  allows one for each user and day. The scheduler only calls it every minute, and only from `dev.ts`.
- **Stored briefings** are parsed when read, so new fields in their schemas must be optional.

## Desktop app

It shows `http://localhost:3000`, in development and when built, and contains neither the web app nor
the API: `pnpm dev` has to run. So its origin is one that `WEB_ORIGINS` allows by default. If the web
app is ever bundled, add `http://tauri.localhost` (Windows) or `tauri://localhost`.

- **Two windows.** `main` is the CRM. `social-browser` is the companion: an ordinary browser window
  for Instagram, X, Threads, Facebook and LinkedIn, where the user signs in and comments by hand.
- **The companion gets no access.** `capabilities/default.json` lists only `main` and no remote URLs,
  and `build.rs` puts the app's commands under the same rule. Never add a label, a remote URL or a
  `core:` permission without the owner's approval. Tests in `lib.rs` send real calls to check it.
- **Never** inject scripts into the companion, read its pages, cookies or requests, or click in it.
- **Links:** `validate_social_url()` decides what the companion may open. `SOCIAL_HOSTS` in
  `packages/core/src/social-url.ts` only chooses the button, and a test keeps both lists equal. Inside,
  any https page is allowed, because logins need it. Links from `main` to a new tab open the user's
  browser.
- **`apps/web` must work without it.** Only `src/lib/desktop-bridge.ts` talks to Tauri, and it falls
  back to a new tab, or does nothing, in a browser.
- **`DesktopNotifier`** asks the API every two minutes, and at once after a sync. It never asks a
  platform. It announces more posts that need a reply, new due follow-ups and a new briefing. What
  was there when the window opened, or while notifications were off, is not news.
- **Turbo:** `build` is only `cargo check`. There is no `dev` script, so `pnpm dev` does not open it.

## Mobile app

Expo SDK 58 with Expo Router. Screens are in `app/(tabs)`, everything else in `src`.

- **Thin client.** All data comes from the HTTP API. No rules, platform SDKs or database here.
- **Import only `@social-crm/core/client`**, never `@social-crm/core`. Phones have no
  `crypto.subtle`, `AbortSignal.timeout()`, `Intl.Segmenter` or `Intl.RelativeTimeFormat`, and the
  app would crash as it starts. A test in `core` checks what that entry point reaches.
- **React version:** Expo decides it, so `react` is pinned here and may differ from `apps/web`. Take
  the versions of Expo's packages from `expo install --check`. It also wants an older TypeScript,
  which can be ignored: the whole repository uses one version.
- **Token:** `MOBILE_API_TOKEN` and the session of the Ura account are kept only in
  `expo-secure-store`, through `src/lib/storage.ts`. If that fails, they are kept in memory. Never use
  `AsyncStorage`, and never log them or put them in a URL. A session is stored in pieces, because
  phones may refuse entries over 2 KB.
- **Links** are opened only by `openSocialDeepLink()`, which accepts https pages of `SOCIAL_HOSTS`.
  `visitSocial()` also asks "Mark as interacted?" when the user comes back, once.
- **Replies in doubt:** if nobody knows whether a reply was posted, the draft is locked until the
  user decides (`Draft.doubt`). Editing it would give it a new key and could post it twice. Never
  send again without a tap.
- **Pulling the feed down** only reloads what is stored. "Sync now" in Settings asks the platforms,
  which costs money on X.
- **Notifications** are local and only work while the app is open. They follow the same rules as
  `DesktopNotifier`. The app asks for permission only when the user turns them on. Expo Go for
  Android cannot make notification channels, so a failure there must not stop anything.
- **Sheets** (`sheet.tsx`) open from inside the one below, because iOS only opens the topmost. On
  Android they cover the whole screen, and Android itself makes them smaller for the keyboard.
- **`build`** bundles for iOS, Android and the browser with `expo export`, which also compiles for the
  phones' JavaScript engine. It makes no installable app and needs neither Xcode nor Android Studio.
- **Tests** use Jest, because React Native needs Expo's preset. `renderRouter()` replaces the timers,
  so wait with `jest.advanceTimersByTimeAsync()`.

| Runs on | Address in Settings | The API needs |
| --- | --- | --- |
| iOS simulator | `http://localhost:4000` | nothing |
| Android emulator | `http://10.0.2.2:4000` | `ALLOW_ANDROID_EMULATOR_HOST=true`, or the token |
| A phone, in the same Wi-Fi | `http://<this computer>:4000` | `API_HOST=0.0.0.0` and `MOBILE_API_TOKEN` |
| Browser (`w` in Expo), as a preview | `http://localhost:4000` | `http://localhost:8081` in `WEB_ORIGINS` |

Android 17 keeps apps from the local network until the user allows it. If Expo Go only says
"Something went wrong", allow "Nearby devices" for it in Android's settings.

## MCP server

| Tools | Resources |
| --- | --- |
| `get_master_feed`, `get_unanswered_comments`, `get_post_comments`, `get_crm_contacts`, `get_crm_contact`, `get_post_performance`, `get_ai_briefing`, `get_connected_accounts` | `crm://briefing/latest`, `crm://triage/unanswered`, `crm://contacts/follow-ups-due` |

- **Read-only, three times over.** `ReadServices` in `reader.ts` only has methods that read, the
  services get no platforms and only the mock AI, and `openReadOnlyDatabase()` makes Postgres
  refuse changes. It never creates or migrates a database: `pnpm dev` or `pnpm db:migrate` does.
  Do not add tools that write, sync or generate without the owner's approval.
- **No logic here.** `reader.ts` calls the services and leaves out what agents should not see.
- **Data from Meta needs consent.** Until the user agrees in the settings of an app, in either mode,
  agents get nothing from Instagram, Facebook or Threads, and every answer says so
  (`metaDataExcluded`, `consentRequired`). `reader.ts` leaves it out, also from searches and counts.
  Whatever you add there has to do the same: a test looks for a marker that is in all of it. A
  briefing is one text about everything, so without consent its `content` is `null` if anything in it
  is about Meta. `accountCount` and `lastSyncedAt` are always left out then, and the AI never gets
  them, or its text could repeat them. A post on Meta is `NOT_FOUND`, like one that does not exist.
- **`createGate()`** runs before every tool and resource. It looks up consent and plan each time, so
  that a change counts at once, and counts the call.
- **On Free,** only `get_unanswered_comments` and `crm://triage/unanswered` answer.
- **Private notes** are left out unless `MCP_ALLOW_PRIVATE_NOTES=true`. The search then skips them
  too (`searchNotes: false`), because a match would reveal what they say. Follow-up notes are shown.
- **stdout belongs to the protocol.** Log only with `log()` in `startup.ts`, which writes to stderr.
- **`MCP_MAX_CALLS_PER_DAY`** (1,000, UTC) limits tool calls and resources of all agents together, or
  each user's plan does. That is counted in memory, by one `CallLimiter` for all connections, because
  this app cannot write. For the same reason, `mcp_api_tokens.last_used_at` stays empty.
- **HTTP** keeps no sessions. In this order, it checks the host and origin (403), the bearer token
  (401), the method (405) and the size of the body (413, over 64 KB). In local mode it does not start
  without a strong `MCP_AUTH_TOKEN`. Only `GET /health` is open.
- **Secrets:** it reads only the `MCP_*` settings and where the database is, never keys of
  platforms or AI.

**Claude Desktop** starts it by itself. Run `pnpm build` once and after each update, add this to
`claude_desktop_config.json` with the full path, and restart Claude Desktop. Call `node` directly,
because package managers can print to stdout. Settings such as `ADAPTER_MODE` go into `"env"`.

```json
{
  "mcpServers": {
    "social-crm": { "command": "node", "args": ["C:/path/to/social-media-crm/apps/mcp/dist/stdio.js"] }
  }
}
```

**Claude Code:** `claude mcp add social-crm -- node C:/path/to/social-media-crm/apps/mcp/dist/stdio.js`

**Agents that connect to a URL** (Muse, Grok Bot, Claude Duet, OpenAI Dots) need `pnpm mcp:http`, a
tunnel with HTTPS to port 4100 such as Tailscale or Cloudflare, and its name in
`MCP_ALLOWED_HOSTS`. Give the agent `https://<name>/mcp` and the header
`Authorization: Bearer <MCP_AUTH_TOKEN>`. There is no OAuth yet, so an agent that cannot send a
header cannot connect.

## Contacts

`CrmService` holds every rule. The routes are thin:

| Route | Does |
| --- | --- |
| `GET /api/contacts?q=&tag=&staleDays=` | Lists contacts, and every tag in use. With `staleDays`, longest neglected first. |
| `GET /api/contacts?pipelineTrack=&pipelineStage=&followUpDue=true` | More filters for the same list. With `followUpDue`, earliest due first. |
| `POST /api/contacts` | Creates one |
| `GET /api/contacts/:contactId` | Details and `recentPosts` |
| `PATCH /api/contacts/:contactId` | Changes the given fields; `handles` and `tags` replace the whole list |
| `DELETE /api/contacts/:contactId` | Deletes it and its handles, never posts or comments |
| `POST /api/contacts/:contactId/interactions` | Logs an interaction, now or at `timestamp` |
| `POST /api/contacts/:contactId/follow-up/complete` | Logs an interaction now and clears the follow-up in one step. Without a follow-up, only logs. |
| `GET /api/feed?contactId=` | Posts by that contact's handles |
| `POST /api/contacts/feed-selection` | `includeIds` and `excludeIds`: adds or removes the `watchlist` tag, up to 200 contacts, all or nothing |
| `POST /api/contacts/import/linkedin-csv` | `{ csv }`: the `Connections.csv` from LinkedIn's data export, up to 2 MB and 2,000 rows |
| `POST /api/contacts/import/x-following` | Whom an X account follows, up to 100, once a month. Costs money in live mode. |

- **"Show in feed"** in the web app is the `watchlist` tag and nothing else. Do not store it twice.
- **Imports** only add contacts, through `createMissing()`: someone whose handle is known is skipped
  and never changed, so repeating one is harmless. Nobody is put on the watchlist unless asked.
- **LinkedIn** is only a platform for contact handles. There is no adapter, and it must never be
  scraped: people come from the user's own export, read by `parseLinkedInConnections()`.
  `linkedInHandleOf()` is the only place that accepts a profile link.
- **X following** spends from the same limits as sync (`x-budget.ts`). It needs the login
  permission `follows.read`, so accounts connected before that have to be reconnected.
- **Handles and tags** are normalized by the Zod schemas in `core`: trimmed, lowercase, without `@`
  or repeats. That is how a post's `authorHandle` finds its contact.
- **One contact per handle:** a handle in use fails with `HandleTakenError` (409), which names its
  owner. It is never moved.
- **`lastInteractionAt`** never moves back, except through `PATCH`. A reply sent here updates it for
  whoever was answered: the author of the parent comment if they are a contact, or else the author
  of the post. That happens after the outbox is `completed`; a failure there is logged and never
  fails the reply. Replies made on the platform are only known if the user logs them.
- **Pipelines** are opt-in. Tracks, stages and labels are only defined in
  `packages/core/src/pipeline.ts`, and `movePipeline()` holds the rules: a stage must belong to its
  track (400), clearing the track clears the stage, a new track without a stage starts at its first
  stage, and the same track keeps its stage. The columns are text, so a new stage needs no migration.
- **Follow-ups:** a `nextFollowUpNote` needs a `nextFollowUpAt` (400), and clearing the time clears
  the note. Only `follow-up/complete` and `PATCH` clear one, never an ordinary interaction.
- **Demo contacts** are seeded once, with the user, so deleted ones do not return.
- **Web links:** `/contacts?contact=<id>` opens a contact, `/?contact=<id>` filters the feed.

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
- **In local mode, there is no login:** the API acts as the seeded user, so both servers listen on
  localhost only. The API also refuses other `Host` names, except for login callbacks. In either mode,
  it refuses anything but reads from other origins.
- **Other devices** need `MOBILE_API_TOKEN`, as `Authorization: Bearer <token>`. Without one, the API
  does not start with an `API_HOST` that they can reach. It goes by the address of the connection,
  because any program can claim `Host: localhost`. The token never helps a request with an `Origin`:
  those come from websites. `access-token.ts` checks tokens, also for the MCP server.
- **Services** take plain JSON, validate it with a Zod schema from `core`, and return plain JSON.
- **User isolation:** another user's record is reported as not found, with exactly the answer for one
  that nobody has. `tenants.test.ts` in `packages/db` and `apps/mcp`, and `multi-tenant.test.ts` in
  `apps/api`, try everything with somebody else's ids. Add what you add there.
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
- **Facebook** has no watchlist: reading other Pages needs a permission Meta reviews separately.
- **To add a platform:** implement `PlatformAdapter`, register it in `apps/api/src/runtime.ts`, and
  add tests like `packages/core/test/live-x.adapter.test.ts`.
