# Soocify web app (frontend)

Next.js 16 · React 18 · TanStack Query · Tailwind CSS (`@/components/ui`)

```bash
cp .env.example .env.local        # NEXT_PUBLIC_API_URL=http://localhost:3001/api/v1
yarn install
yarn dev                          # http://localhost:3000
```

| Command | Does |
|---|---|
| `yarn lint` / `npx tsc --noEmit` | Lint and typecheck |
| `yarn test:e2e` | Playwright browser tests (needs the API and app running) |
| `yarn build && yarn start` | Production build and start |

The design system is described in [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md).
More: [architecture](../docs/architecture.md) · [development](../docs/development.md)
