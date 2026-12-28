# Architecture

```
            ┌──────────────┐   REST /api/v1    ┌───────────────────────────┐
 Browser ──▶│  Next.js app │ ────────────────▶ │        NestJS API         │
            │  (frontend/) │ ◀──── socket.io ──│        (backend/)         │
            └──────────────┘   org:changed     │                           │
                                               │  modules/  schedulers     │
 AI assistant ── MCP (JSON-RPC, /api/v1/mcp) ─▶│  adapters per network     │
 Your code ───── REST + API key, webhooks ────▶│                           │
                                               └──┬──────────┬──────────┬──┘
                                                  │          │          │
                                             Postgres 16   Redis 7   S3 bucket
                                                  │
                                     pg_notify triggers ──▶ live updates
 Social networks ── OAuth, publish, insights ◀───┘ (adapters)
                 ── webhooks (Meta, X, Threads) ─▶ /api/v1/webhooks/*
```

## Backend (`backend/src`)

| Area | Modules |
|---|---|
| Identity | `auth`, `users`, `organizations`, `permissions`, `account-types` |
| Publishing | `posts`, `approval`, `content-categories` (queues), `content-sources` (RSS), `social-sets`, `schedules` |
| Channels | `social-accounts` (one **adapter** per network in `adapters/`), `discord`, `sync-logs` |
| Engagement | `inbox` (webhooks plus polling), `notifications`, `mail` |
| Insight | `analytics`, `competitors`, `links` (short links and UTM tags) |
| AI and media | `ai` (OpenAI and Gemini), `media` (library, editor, captions) |
| Ads | `ads` (Meta, Google, TikTok, LinkedIn, Pinterest, Snapchat) |
| Developer | `developer` (API keys, webhooks, public API), `mcp` (MCP server and OAuth) |
| Live updates | `realtime` (socket gateway, `org_changed` listener), `websockets` |
| Self-hosted stubs | `subscriptions`, `credits`: kept so module wiring is unchanged; every limit is unlimited |

**Adding a network:** implement the adapter interface in
`social-accounts/adapters/`, register it in the adapter factory, and add its OAuth keys
to the config. The rest of the app (composer, calendar, analytics) picks it up from
the platform list.

### Live updates

Postgres triggers call `pg_notify('org_changed', {org, resources})` whenever posts,
categories, accounts, permissions and similar data change. `OrgChangesListener` relays
these to the workspace's socket room as `org:changed`, and the web app refetches only
the affected queries. Data stays fresh across tabs and teammates without polling,
whether the change came from the UI, the API, MCP or a scheduler.

### Background jobs

Scheduled jobs (`@nestjs/schedule`) run inside the API process. They publish due
posts, refresh tokens, sync analytics, poll inboxes for networks without webhooks
(every 10 minutes), and run a webhook backstop hourly and on startup.

### Data

TypeORM entities sit beside each module. Schema changes are **migrations**
(`src/database/migrations`), one transaction each. `seed:defaults` creates the
permission catalogue, the built-in roles and the core menu, and is safe to run
again.

## Frontend (`frontend/src`)

- `app/`: Next.js App Router. `(dashboard)/` holds the signed-in app, and `login`,
  `register`, `oauth/authorize` and the other routes are public.
- `components/ui`: the shared Tailwind component kit (buttons, dialogs, tabs and so on).
- `services/api.ts`: the typed API client. `hooks/useQueries.ts` and `lib/liveQueries.ts`:
  React Query hooks, refreshed by `org:changed`.
- `config/`: navigation, plan stubs and platform metadata.
