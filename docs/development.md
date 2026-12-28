# Development

## Setup

```bash
# Postgres 16 and Redis 7, e.g.:
docker run -d --name soocify-pg -e POSTGRES_USER=soocify -e POSTGRES_PASSWORD=soocify \
  -e POSTGRES_DB=soocify -p 5432:5432 postgres:16-alpine
docker run -d --name soocify-redis -p 6379:6379 redis:7-alpine

cd backend
cp .env.example .env            # DB_*, REDIS_*, JWT_*, ENCRYPTION_KEY
yarn install
npm run migration:run && npm run seed:defaults
npm run start:dev               # http://localhost:3001, Swagger at /api/docs

cd ../frontend
cp .env.example .env.local
yarn install
yarn dev                        # http://localhost:3000
```

## Checks (the same ones CI runs)

| | Backend | Frontend |
|---|---|---|
| Lint | `yarn lint` | `yarn lint` |
| Types | `npx tsc --noEmit` | `npx tsc --noEmit` |
| Unit tests | `npx jest src` | none |
| End-to-end | `npm run test:e2e` (see [backend/test/README.md](../backend/test/README.md)) | `yarn test:e2e` (Playwright; needs the API and app running) |
| Build | `yarn build` | `yarn build` |

Browser tests read `E2E_BASE_URL` (default `http://localhost:3000`) and
`E2E_API_URL` (default `http://localhost:3001/api/v1`). The first run needs
`npx playwright install chromium`.

## Database changes

```bash
cd backend
npm run migration:generate -- src/database/migrations/AddSomething   # from entity changes
npm run migration:run
npm run migration:revert                                              # undo the last one
```

Never edit a migration that has been merged. Add a new one instead.

## Conventions

- Commits and PR titles follow [Conventional Commits](https://www.conventionalcommits.org)
  (`feat(inbox): …`, `fix(posts): …`).
- UI uses Tailwind and `@/components/ui`. Don't add another component library.
- Every new endpoint needs a permission (`@RequirePermissions`), and every new MCP tool needs a
  scope.
- Comments explain **why**, not what.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for the pull request process.
