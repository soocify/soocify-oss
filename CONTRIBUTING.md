# Contributing to Soocify

Thanks for helping. This page explains how to get a change merged.

## How it works

1. **Fork** the repository and create a branch from `main`
   (`feat/bluesky-replies`, `fix/queue-timezone`).
2. Make **one focused change**. Open an issue first for anything large, so we can
   agree on the approach before you spend time on it.
3. Open a **pull request** using the template. Drafts are welcome.
4. **Automated checks** run (see below). A first-time contributor's workflows start
   once a maintainer approves them.
5. **Claude reviews** the PR automatically and posts a verdict:
   ✅ looks good, ⚠️ needs changes, or ❌ rejected, always with the reason and
   what to change. It advises; a maintainer makes the final decision.
6. A **maintainer reviews** and approves. PRs are squash-merged, so the PR title
   becomes the commit message.

## Requirements for a PR to be merged

Every item is enforced by a required check or by branch rules:

| Rule | Checked by |
|---|---|
| Backend typechecks, unit tests pass, migrations apply to an empty database, build succeeds | `CI / Backend` |
| Frontend typechecks and builds | `CI / Frontend` |
| Docker images build | `CI / Docker` |
| Title follows [Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary`, lowercase subject | `PR rules / title` |
| Template filled in: What, Why, How it was tested, checklist ticked | `PR rules / description` |
| At most 1500 changed lines and 60 files | `PR rules / size` |
| No secrets or `.env` files | `PR rules / secrets` |
| No new dependency with a high-severity vulnerability | `PR rules / dependencies` |
| No new CodeQL security findings | `CodeQL` |
| Approved by a code owner; approval dismissed if you push again | branch ruleset |
| All review conversations resolved | branch ruleset |
| Up to date with `main` | branch ruleset |

Allowed title types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`,
`ci`, `chore`, `revert`.

## Code rules

- **Backend** (NestJS, TypeORM):
  - Scope every query to the organization. Data must never leak between workspaces.
  - Check permissions on new endpoints with the existing guards and `@RequirePermissions`.
  - Schema changes need a **new** migration in `backend/src/database/migrations`.
    Never edit a migration that is already merged.
  - Add tests for new logic (`*.spec.ts` next to the code).
- **Frontend** (Next.js, React, Tailwind):
  - Use Tailwind and the components in `@/components/ui`. No MUI or other UI kits.
  - Keep server data in React Query hooks under `src/hooks`.
- **Dependencies**: only add one with a reason in the PR description.
- **Secrets**: never commit keys or `.env` files. Add new variables, empty, to
  `.env.example`.
- **No unrelated changes**: reformatting or renaming outside your change makes
  review harder and will be asked to be split out.

## Running it locally

See [docs/development.md](docs/development.md). Before pushing, run the checks CI runs:

```bash
cd backend  && yarn lint && npx tsc --noEmit && npx jest src && npm run test:e2e
cd frontend && yarn lint && npx tsc --noEmit && yarn test:e2e
```

New behaviour needs tests: a unit test beside the code, an API case in
`backend/test/e2e/`, or a browser case in `frontend/e2e/` for user-facing flows.

## Reporting bugs and security issues

Use the issue templates for bugs and features. Report security problems
privately, as described in [SECURITY.md](SECURITY.md).

By contributing you agree that your work is released under this project's license
([PolyForm Noncommercial 1.0.0](LICENSE)), and that Soocify may also offer your contribution
under its commercial licences,
and you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
