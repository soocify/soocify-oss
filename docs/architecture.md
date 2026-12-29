# Architecture

```
            ┌──────────────┐   REST /api/v1    ┌──────────────────────────────┐
 Browser ──▶│  Next.js app │ ────────────────▶ │    Rust API (Axum / SQLx)    │
            │  (frontend/) │ ◀──── socket.io ──│         (backend/)           │
            └──────────────┘   org:changed     │                              │
                                               │  crates/core  crates/server  │
 AI assistant ── MCP (JSON-RPC, /api/v1/mcp) ─▶│  crates/cli   schedulers     │
 Your code ───── REST + API key, webhooks ────▶│  13 social platform adapters │
                                               └──────┬───────────────┬───────┘
                                                      │               │
                                                 Postgres 16     R2 / S3 / disk
                                                      │
                                         pg_notify triggers ──▶ live updates
 Social networks ── OAuth, publish, insights ◀───────┘ (adapters)
                 ── webhooks (Meta, X, Threads, LinkedIn, TikTok, YouTube) ─▶ /api/v1/webhooks/*
```

## Backend (`backend/crates/`)

The backend is a Cargo workspace (Rust 1.88+) split into three crates:

- `crates/core` (`soocify-core`) — all HTTP routes, services, SQLx repositories, social adapters, OAuth, crypto, SMTP/IMAP, R2/S3 storage, realtime Socket.IO (`socketioxide`), and background schedulers.
- `crates/server` (`soocify-server`) — the HTTP + Socket.IO server binary.
- `crates/cli` (`soocify-cli`) — database `migrate` and `seed` CLI binary.

| Area | Modules (`crates/core/src/modules/`) |
|---|---|
| Identity | `auth`, `users`, `user_emails`, `user_activity`, `organizations`, `permissions`, `account_types`, `invitations`, `bootstrap` |
| Publishing | `posts`, `content_categories` (queues), `content_sources` (RSS & hashtags), `social_sets` |
| Channels | `social_accounts`, `social_platforms` (13 network adapters + browser OAuth), `discord`, `sync_logs` |
| Engagement | `inbox`, `inbox_leads`, `inbox_email` (IMAP/SMTP), `inbox_webhooks`, `notifications`, `notifications_log`, `email_log` |
| Insight | `analytics`, `competitors`, `links` (short links and click tracking) |
| AI and media | `ai` (OpenAI, Gemini, Anthropic BYOK), `ai_chat`, `media` (library, video editor, captions) |
| Ads | `ads` (Meta, Google, TikTok, LinkedIn, Pinterest, Snapchat) |
| Developer | `developer` (API keys, webhooks), `public_api` (`/api/v1/v1/*`), `mcp` (JSON-RPC), `mcp_oauth` (OAuth 2.1 + PKCE) |
| Live updates | `realtime` (`socketioxide` server + Postgres `LISTEN org_changed` relay) |

**Adding a network:** implement `SocialAdapter` in `crates/core/src/modules/social_platforms/`, register its OAuth flow in `oauth.rs`, and add its metadata in `frontend/src/config/platforms.tsx`.

### Live updates

Postgres triggers emit `pg_notify('org_changed', {org, resources})` whenever posts,
categories, accounts, permissions, or settings change. The Rust `realtime` listener
relays events to the workspace's Socket.IO room as `org:changed`, and the web app
refetches only the affected React Query keys. No Redis is required.

### Background jobs

Ten Postgres advisory-locked schedulers run inside `soocify-server` (`crates/core/src/scheduler.rs`):
publishing due posts, refreshing expiring OAuth tokens, syncing analytics, polling
inboxes, processing RSS feeds, running category queues, and processing async AI jobs.
Set `DISABLE_BACKGROUND_JOBS=true` on web-only replicas.

### Data

Schema changes are plain numbered SQL migrations under `backend/migrations/`
(`0001_init.sql`, etc.), applied via `cargo run -p soocify-cli -- migrate`.
`cargo run -p soocify-cli -- seed` populates default account types, permissions,
built-in roles, sidebar items, and the initial admin account, and is safe to re-run.

## Frontend (`frontend/src/`)

- `app/`: Next.js App Router. `(dashboard)/` holds the signed-in workspace, and
  `login`, `oauth/authorize`, `invitations/[token]` and docs routes are public.
- `components/ui`: the shared Tailwind component kit (buttons, dialogs, tabs, inputs).
- `services/api.ts`: the typed API client. `hooks/useQueries.ts` and `lib/liveQueries.ts`:
  React Query hooks, refreshed by `org:changed`.
- `ee-slots.ts`: empty extension hook points for optional add-on packages.
- `config/`: navigation, settings nav, and platform metadata.
