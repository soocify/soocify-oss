# Soocify OSS — Rust Backend (`backend`)

Rust backend for Soocify OSS using **Axum + SQLx (PostgreSQL) + Socketioxide (Socket.IO v4) + Lettre (SMTP) + Utoipa (OpenAPI)**, organized as a Cargo workspace (see [STRUCTURE.md](./STRUCTURE.md)).

## Workspace Layout

- `crates/core` (`soocify-core`) — shared library: config, DB pool & migrations, auth/JWT, Socket.IO + Postgres `LISTEN/NOTIFY` realtime bridge, OpenAPI, `CoreExtension` hook point (for optional add-on crates such as `soocify-ee`), and all feature modules.
- `crates/server` (`soocify-server`) — HTTP + Socket.IO server binary.
- `crates/cli` (`soocify-cli`) — database migration & single-workspace seed CLI.
- `migrations/` — clean SQLx baseline migrations (`0001_init.sql` – `0008_wave6_chat_webhooks_discord.sql`).
- `tests/` — shared `tests/common/mod.rs` and per-feature integration test files.

## Quick Start

```bash
cd backend
cp .env.example .env

# Run SQLx baseline migrations
cargo run -p soocify-cli -- migrate

# Seed default account types, permissions, roles, sidebar items, and initial workspace + admin
cargo run -p soocify-cli -- seed
# (Optional: override workspace type to agency)
cargo run -p soocify-cli -- seed --type agency

# Start the HTTP + Socket.IO server on :3001
cargo run -p soocify-server
```

Open Swagger UI at `http://localhost:3001/api/docs` and health check at `http://localhost:3001/api/v1/system/health`.

## Porting Roadmap

- [x] **Workspace & Architecture** (`crates/{core,server,cli}`, `CoreExtension` hook point, per-feature folders with `mod/handlers/service/repo/dto/model`)
- [x] **Phase 1 — Core Foundation** (`system`, `auth`, `bootstrap`, `account-types`, `branding`, `organizations`, `users`, `permissions` & `roles`, Socket.IO realtime)
- [x] **Phase 2 — Content & Publishing** (`clients`, `social-accounts`, `social-sets`, `posts` & approvals & content plans, `content-categories`, `links` + `/s/{code}`, `media`)
- [x] **Phase 3 — Unified Inbox, Leads & Multi-Provider Email OAuth** (`inbox`, `inbox-leads`, `inbox-email` with Microsoft, Google, Zoho multi-DC & Yahoo OAuth)
- [x] **Phase 4 — Analytics, Competitors & Notifications** (`analytics`, `competitors`, `notifications` including `aiAssistantReplies` & `pushAiAssistantReply`)
- [x] **Phase 5 — AI Studio, Ads, Developer API & MCP Server** (`ai`, `ads`, `developer` API keys & webhooks, un-enveloped JSON-RPC 2.0 `mcp`, `public_api`, `mcp_oauth` RFC 8414/9728)
- [x] **Waves 1–6 — Parity Modules & Video Studio** (`sync_logs`, `notifications_log`, `email_log`, `user_activity`, `invitations`, `user_emails`, `content_sources`, `ai_chat`, `inbox_webhooks`, `discord`, `jobs` ownership switches, video editor/AI assistant/colour look/audio enhance, AI-reply notifications)
- [x] **Full Rust Cut-over** (13 social platform adapters + `PostPublisher`, AES-256-GCM SIV `crypto`, async SMTP `mailer`, R2/S3 SigV4 `storage`, Postgres-locked `scheduler`, Docker & CI switched to Rust)
