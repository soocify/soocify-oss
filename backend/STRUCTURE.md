# backend-rs — target structure

How the Rust backend should be laid out as it grows. The current single-crate,
one-file-per-module layout is fine for Phase 1; move to this before the port gets
much bigger (it is cheap now, expensive later).

## 1. Cargo workspace

```
backend-rs/
  Cargo.toml              # [workspace] members = ["crates/*"]
  crates/
    core/                 # soocify-core (library, public): everything shared
      src/
        lib.rs            # build_router(), module registration
        config.rs  db.rs  error.rs  response.rs  state.rs
        auth/             # middleware, JWT, permission checks
        realtime/         # Socket.IO, LISTEN/NOTIFY bridge
        openapi.rs
        modules/          # one folder per feature (see 2)
    server/               # soocify-server (binary): main.rs, wires crates together
      src/main.rs
    cli/                  # soocify-cli (binary): migrate, seed, admin tasks
      src/{main.rs, seed.rs}
  migrations/
  tests/
```

Later, the private paid add-on is just another crate (`soocify-ee`, in the private
repo) that depends on `soocify-core` and registers its own modules. `server`
includes it behind a Cargo feature:

```toml
# crates/server/Cargo.toml
[features]
ee = ["dep:soocify-ee"]
```

Rule: **`core` never depends on `ee`.** Shared code exposes hook points (a module
registry, traits) that `ee` plugs into; `ee` never edits `core` files.

## 2. One folder per feature

```
modules/posts/
  mod.rs        # pub fn router() — routes only
  handlers.rs   # HTTP layer: extract request → call service → build response
  service.rs    # business rules (schedule, approve, publish); no HTTP types
  repo.rs       # all SQL for this feature (sqlx queries live only here)
  dto.rs        # request/response types (CreatePostDto, PostView, …)
  model.rs      # database row types (PostRow, …)
```

- Handlers stay thin. No `sqlx::query` in handlers.
- Services take a repo/pool and plain types, so background jobs (scheduler,
  publisher, inbox sync) and tests can call them without HTTP.
- Small features (`system`, `branding`) can stay as a single `mod.rs` until they
  grow past ~300 lines.

Current files to split first: `posts.rs` (1,100+ lines), `auth.rs` (~1,000),
`permissions.rs` (~800).

## 3. One owner for the database schema

The NestJS backend manages the same tables with TypeORM migrations. Two migration
systems on one database will drift or collide. Pick one, explicitly:

- **While both backends run:** TypeORM owns the schema. Rust reads it and does not
  migrate (`migrations/` here is only for fresh Rust-only installs, and must match
  the TypeORM schema exactly).
- **At cut-over:** move ownership to sqlx in one step and stop TypeORM migrations
  at the same time. Every NestJS migration added before then must be mirrored here.

## 4. Tests

```
tests/
  common/mod.rs     # spawn app, test DB, auth helpers, fixtures
  auth.rs  posts.rs  permissions.rs  …   # one file per feature
```

Unit tests for services go next to the code (`#[cfg(test)] mod tests`).

## 5. Porting checklist (NestJS → Rust)

Keep this list current so new NestJS features are not lost in the port.
Newest first.

| Feature | NestJS location | Rust status |
|---|---|---|
| Cargo workspace (`crates/{core,server,cli}`) & `CoreExtension` hook point | — | done |
| Per-feature folder split (`mod/handlers/service/repo/dto/model`) for all large modules | — | done |
| AI-reply notifications (in-app, push, email) | `notifications/notification-email.service.ts` `notifyAiAssistantReply`, `pug/ai-assistant-reply.pug` | done |
| Video editor AI assistant (`POST media/video/assistant`, `…/assistant/report`) | `media/video-assistant.service.ts` | done |
| Colour look from text (`POST media/video/look`) | `media/video-assistant.service.ts` `colourLook` | done |
| Audio clean-up (`POST media/audio/enhance`) | `media/video-editor.service.ts` `enhanceAudio` | done |
| Video render: adjustment layers, colour pipeline, track volume | `media/video-editor.service.ts` | done |
| Logs & activity (`sync-logs`, `notification-logs`, `email-logs`, `activity`) | `sync-logs`, `notifications-log`, `mail`, `user-activity` | done |
| Team invitations, user secondary emails, content sources (hashtags & RSS) | `users`, `content-sources` | done |
| AI chat, public `/v1/*` API, MCP OAuth 2.1, inbox webhooks, Discord, job ownership | `ai`, `developer`, `mcp`, `inbox`, `discord` | done |
| Notification preferences `aiAssistantReplies`, `pushAiAssistantReply` | `notifications/notification-preferences.service.ts` | done |
| Social accounts, posts, scheduling, media (Phase 2) | — | done |
| Inbox, leads, multi-provider email OAuth (Phase 3) | — | done |
| Analytics, competitors, notifications (Phase 4) | — | done |
| AI Studio, ads, developer API, MCP server (Phase 5) | — | done |
