# Development

## Setup

```bash
# Postgres 16 (no Redis needed), e.g.:
docker run -d --name soocify-pg -e POSTGRES_USER=soocify -e POSTGRES_PASSWORD=soocify \
  -e POSTGRES_DB=soocify -p 5432:5432 postgres:16-alpine

cd backend
cp .env.example .env            # DB_*, JWT_*, ENCRYPTION_KEY, ADMIN_*
cargo run -p soocify-cli -- migrate
cargo run -p soocify-cli -- seed
cargo run -p soocify-server     # http://localhost:3001, Swagger at /api/docs

cd ../frontend
cp .env.example .env.local
yarn install --frozen-lockfile
yarn dev                        # http://localhost:3000
```

## Checks (the same ones CI runs)

Run everything locally in one command before opening a PR:

```bash
./scripts/test-all.sh           # offline Rust + Frontend + Governance + Leak checks
./scripts/test-all.sh --live-db # also runs migrate/seed idempotency + live Postgres api_e2e
```

| Check | Backend (Rust 1.88) | Frontend (Node 22 + Yarn) |
|---|---|---|
| Format / Lint | `cargo fmt --all -- --check` & `cargo clippy --workspace --all-targets -- -D warnings` | `yarn lint` |
| Types | checked by `cargo clippy` | `npx tsc --noEmit -p tsconfig.json` |
| Unit & integration | `cargo test --workspace --locked` | `yarn test` (Vitest + Node 22 tests) |
| Live API / Browser E2E | `cargo test --workspace --test api_e2e -- --ignored --test-threads=1` | `yarn test:e2e` (Playwright; needs API & web running) |
| Build | `cargo build --release --locked` | `yarn build` |

Browser tests read `E2E_BASE_URL` (default `http://localhost:3000`) and
`E2E_API_URL` (default `http://localhost:3001/api/v1`). The first run needs
`npx playwright install chromium`.

## Database changes

Add a new numbered SQL file in `backend/migrations/` (for example `0009_add_something.sql`)
and run:

```bash
cd backend
cargo run -p soocify-cli -- migrate
```

Never edit or delete a migration that has been merged — CI enforces migration immutability.

## Conventions

- Commits and PR titles follow [Conventional Commits](https://www.conventionalcommits.org)
  (`feat(inbox): …`, `fix(posts): …`).
- UI uses Tailwind and `@/components/ui`. Don't add another component library.
- Every new protected endpoint checks `AuthUser` + permissions, and every new MCP tool
  enforces a scope.
- Comments explain **why**, not what.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for the pull request process.
