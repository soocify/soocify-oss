# AGENTS.md

Guide for AI coding agents (Codex, Claude Code, Cursor, Copilot, Gemini, Jules, …)
and for humans who want the short version. The human-facing docs are
[README.md](README.md), [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/](docs/).

## What this is

Soocify is a **source-available social media management app**: scheduling and
publishing to 13 networks, a unified inbox (comments, DMs, email, leads),
analytics, ads, an AI studio, a browser video editor, and an **MCP server** so AI
assistants can drive it. Licence: [PolyForm Noncommercial 1.0.0](LICENSE).

## Layout

```
backend/                  Rust Cargo workspace (Axum 0.8, SQLx, Postgres 16, Socketioxide)
  crates/core/            soocify-core: every feature (library)
    src/modules/<feature>/  mod.rs (routes) · handlers.rs · service.rs · repo.rs (SQL) · dto.rs · model.rs
    src/auth/ realtime/ jobs.rs scheduler.rs storage.rs mailer.rs …
  crates/server/          soocify-server: HTTP binary, registers modules and extensions
  crates/cli/             soocify-cli: `migrate`, `seed`
  migrations/             numbered SQL files (append only)
  tests/                  integration tests (`common/` helpers, `api_e2e.rs` needs Postgres)
  STRUCTURE.md            backend layout rules: read before adding a module
frontend/                 Next.js 16, React 19, TanStack Query, Tailwind
  src/app/(dashboard)/    pages
  src/components/ui/      the design system: use these, never MUI or another kit
  src/components/studio/video/   video editor (pure edit ops in ops.ts, unit tests in __tests__/)
  src/hooks/              React Query hooks for server data
  src/services/api.ts     the API client
  e2e/                    Playwright tests
docs/                     self-hosting, configuration, MCP, architecture, development
scripts/test-all.sh       runs every check CI runs
```

## Setup

```bash
docker run -d --name soocify-pg -e POSTGRES_USER=soocify -e POSTGRES_PASSWORD=soocify \
  -e POSTGRES_DB=soocify -p 5432:5432 postgres:16-alpine
cd backend && cp .env.example .env
cargo run -p soocify-cli -- migrate && cargo run -p soocify-cli -- seed
cargo run -p soocify-server                      # API on :3001, Swagger at /api/docs
cd ../frontend && cp .env.example .env.local && yarn install --frozen-lockfile && yarn dev   # :3000
```

Requirements: Rust 1.88 (rustfmt, clippy), Node 22 + Yarn 1, Postgres 16, ffmpeg (for video).

## Checks: run before you say you are done

```bash
./scripts/test-all.sh             # fmt, clippy, cargo tests, lint, typecheck, vitest, build, leak check
./scripts/test-all.sh --live-db   # + migrations/seed and live API tests against Postgres
```

Individually:

| | Backend (`cd backend`) | Frontend (`cd frontend`) |
|---|---|---|
| Format / lint | `cargo fmt --all -- --check` · `cargo clippy --workspace --all-targets -- -D warnings` | `yarn lint` |
| Types | (clippy) | `npx tsc --noEmit -p tsconfig.json` |
| Unit tests | `cargo test --workspace` | `yarn test` |
| Browser | — | `yarn test:e2e` (API and web must be running) |
| Build | `cargo build --release` | `yarn build` |

All must pass. CI also runs CodeQL, cargo-deny (`backend/deny.toml`), OSV,
Trivy, a secret scan and an open-core leak check.

## How to add things

- **Backend feature:** new folder `crates/core/src/modules/<name>/` following
  `backend/STRUCTURE.md`:
  - Handlers stay thin, logic goes in `service.rs`, and SQL only in `repo.rs`.
  - Register `router()` in `crates/core/src/lib.rs`.
  - Add the OpenAPI entries in `openapi.rs`.
  - Add tests, either `#[cfg(test)]` next to the code or in `backend/tests/`.
- **Endpoint permission:** start the handler with
  `auth.require_permission(&state.db, "<resource>", "<action>").await?;` and scope
  every query to `auth.organization_id`.
- **Schema change:** add a **new** file `backend/migrations/NNNN_description.sql`,
  numbered after the latest one. Never edit, rename or delete an existing migration.
  CI rejects it.
- **MCP tool:** add the definition (name, description, input schema, required scope)
  in `crates/core/src/modules/mcp/service.rs`, implement it there, add a test, and
  list it in `docs/mcp.md`. Tools that publish or spend money must stay opt-in by scope;
  `create_post` only ever makes drafts.
- **Frontend page:** `src/app/(dashboard)/<route>/page.tsx`:
  - build it with `@/components/ui` and Tailwind;
  - fetch through a hook in `src/hooks` that calls `src/services/api.ts`;
  - add a Playwright test for the user flow.
- **Editor logic:** add pure functions in `components/studio/video/ops.ts` (project
  in, project out), with a vitest test in `__tests__/`.
- **New env var:** add it, empty, to `backend/.env.example` and document it in
  `docs/configuration.md`.

## Rules

- **Never commit secrets** or `.env` files. Never print secret values.
- **Workspace isolation:** every query is scoped to the caller's organization.
  Data must never leak between workspaces.
- **Rust:**
  - No `unwrap()`, `expect()`, `panic!()` or `todo!()` outside tests.
  - Use bound sqlx parameters, never string-built SQL.
  - No blocking calls in async code.
- **Frontend:** Tailwind and `@/components/ui` only (no MUI). Server data goes
  through React Query.
- **Open-core boundary:**
  - Paid features (billing, payments, marketplace, advocacy, community, referrals,
    coupons, blog, platform admin) and any `ee/` code do not belong here.
  - Extensions plug in through `CoreExtension` / `ExtensionRegistry` (backend) and
    `src/ee-slots.ts` (frontend). Never add code that depends on them.
- **No new dependency** without a reason. It must pass `cargo deny` (permissive
  licences, crates.io only, no OpenSSL; use rustls).
- **Keep changes focused:** no unrelated reformatting or renames. PRs over 1,500
  lines or 60 files are rejected.
- **Commits and PR titles** use Conventional Commits: `feat(inbox): add Bluesky replies`,
  with a lowercase subject. Fill in the PR template (What / Why / How it was tested).
- **Don't add "generated by" lines or AI co-author trailers** to commits.

## Where to look

| Question | File |
|---|---|
| Every environment variable, connecting each network | [docs/configuration.md](docs/configuration.md) |
| How modules, live updates and background jobs fit together | [docs/architecture.md](docs/architecture.md) |
| MCP endpoint, scopes, tool reference | [docs/mcp.md](docs/mcp.md) |
| Running in production | [docs/self-hosting.md](docs/self-hosting.md) |
| API reference | Swagger UI at `http://localhost:3001/api/docs` |
