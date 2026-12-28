# Tests

| Kind | Where | Run |
|---|---|---|
| Unit | `src/**/*.spec.ts` | `npx jest src` |
| API end-to-end | `test/e2e/*.e2e-spec.ts` | see below |

The e2e suite boots the whole app against a real Postgres and Redis, signs up a
workspace, uses it, mints an API key and drives the MCP server with it.

```bash
createdb soocify_e2e
source test/e2e-env.sh          # points the app at soocify_e2e, blanks outside keys
npm run migration:run && npm run seed:defaults
npm run test:e2e
```

`DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `REDIS_HOST` and `REDIS_PORT`
may be set before sourcing the file to use other servers. CI runs this suite on
every pull request.
