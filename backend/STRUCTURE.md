# Backend Structure (`backend/`)

How the Rust backend workspace is laid out and maintained.

## 1. Cargo workspace

```
backend/
  Cargo.toml              # [workspace] members = ["crates/*"]
  crates/
    core/                 # soocify-core (library): all shared features & infra
      src/
        lib.rs            # build_router(), CoreExtension & ExtensionRegistry
        config.rs  db.rs  crypto.rs  error.rs  mailer.rs  response.rs
        scheduler.rs  state.rs  storage.rs  jobs.rs  openapi.rs
        auth/             # JWT, HttpOnly cookies & CSRF, permission checks
        realtime/         # Socket.IO v4 (socketioxide) + Postgres LISTEN/NOTIFY
        modules/          # one folder per feature (see 2)
    server/               # soocify-server (binary): HTTP + Socket.IO entrypoint
      src/main.rs
    cli/                  # soocify-cli (binary): migrate and seed CLI
      src/{main.rs, seed.rs}
  migrations/             # numbered SQLx migrations (0001_init.sql, ...)
  tests/                  # offline integration, security, PoC & live Postgres E2E tests
```

Optional add-on crates (such as a private Enterprise add-on) depend on `soocify-core`,
implement `CoreExtension`, and register themselves with `ExtensionRegistry`.

Rule: **`soocify-core` never depends on any private add-on crate.**

## 2. One folder per feature

```
modules/posts/
  mod.rs        # pub fn router() — routes only
  handlers.rs   # HTTP layer: extract request -> call service -> build response
  service.rs    # business rules (schedule, approve, publish); no HTTP types
  repo.rs       # all SQL for this feature (sqlx queries live only here)
  dto.rs        # request/response types (CreatePostDto, PostView, ...)
  model.rs      # database row types (PostRow, ...)
```

- Handlers stay thin. No `sqlx::query` in handlers.
- Services take a pool/repo and plain types, so background jobs (scheduler,
  publisher, inbox sync) and tests can call them without HTTP.
- Small features (`system`, `bootstrap`) stay as a single file until they grow past ~300 lines.

## 3. Database schema & migrations

SQLx owns the database schema via numbered SQL files in `backend/migrations/`:

- Run `cargo run -p soocify-cli -- migrate` to apply migrations.
- Run `cargo run -p soocify-cli -- seed` to seed account types, permissions, built-in roles,
  sidebar items, and the initial admin workspace (idempotent).
- **Never modify or delete an existing migration** after it is merged; always add a new
  numbered `.sql` file instead (CI enforces migration immutability).

## 4. Tests

```
tests/
  common/mod.rs       # test AppConfig & JSON helpers
  auth.rs             # JWT mint/verify & account-type rules
  permissions.rs      # slugify & config duration parsing
  posts.rs            # envelopes, OpenAPI, router & extension registry
  notifications.rs    # notification preference keys
  cutover_poc.rs      # crypto, mailer, R2 SigV4, scheduler, adapters & live router PoC
  http_security.rs    # headers, CORS, CSRF, 401 guard matrix, webhook signatures
  api_e2e.rs          # live PostgreSQL E2E lifecycle (`-- --ignored --test-threads=1`)
```

Unit tests for services and helpers live alongside their implementation (`#[cfg(test)] mod tests`).
