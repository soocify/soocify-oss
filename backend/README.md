# Soocify API (backend)

NestJS · TypeORM · PostgreSQL 16 · Redis 7 · socket.io

```bash
cp .env.example .env              # fill in the "Required" block
yarn install
npm run migration:run && npm run seed:defaults
npm run start:dev                 # http://localhost:3001 · Swagger at /api/docs
```

| Command | Does |
|---|---|
| `yarn lint` / `npx tsc --noEmit` | Lint and typecheck |
| `npx jest src` | Unit tests |
| `npm run test:e2e` | API end-to-end tests ([setup](test/README.md)) |
| `npm run migration:generate -- src/database/migrations/Name` | New migration from entity changes |
| `npm run build && npm run start:prod` | Production build and start |

More: [architecture](../docs/architecture.md) · [configuration](../docs/configuration.md) ·
[MCP server](../docs/mcp.md) · [development](../docs/development.md)
