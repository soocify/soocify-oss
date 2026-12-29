# Contributing to Soocify

Thanks for helping. This page explains how to get a change merged cleanly.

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
| Rust backend passes `fmt`, `clippy -D warnings`, unit/integration tests, fresh DB `migrate` + `seed`, and live API E2E | `CI / Backend Rust` |
| Frontend lints (`yarn lint`), typechecks (`yarn type-check`), passes unit tests (`yarn test`), and builds (`yarn build`) | `CI / Frontend` |
| Security audit, SQL migration checks, and Docker Compose config validate cleanly | `CI / Security audit, migrations & Docker Compose config` |
| Browser end-to-end tests pass | `CI / Browser end-to-end` |
| Docker images build | `CI / Docker` |
| No private `ee/` paths, secrets, or local machine paths | `Leak Check` |
| Title follows [Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary`, lowercase subject | `PR rules / title` |
| Template filled in: What, Why, How it was tested, checklist ticked | `PR rules / description` |
| At most 1500 changed lines and 60 files | `PR rules / size` |
| No secrets or `.env` files | `PR rules / secrets` |
| No new dependency with a high-severity vulnerability | `PR rules / dependencies` |
| `LICENSE` / `Required Notice:` and `CODEOWNERS` preserved; existing migrations unchanged | `PR rules / License, CODEOWNERS & immutable migrations` |
| No new CodeQL security findings in TypeScript or workflow files | `CodeQL (javascript-typescript, actions)` |
| Approved by a code owner; approval dismissed if you push again | branch ruleset |
| All review conversations resolved | branch ruleset |
| Up to date with `main` | branch ruleset |

Allowed title types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`,
`ci`, `chore`, `revert`.

## Code rules

- **Backend** (Rust — Axum, SQLx, Socketioxide):
  - Scope every query to `auth.organization_id`. Data must never leak between workspaces.
  - Check permissions on new endpoints with `auth.require_permission(&state.db, resource, action).await?`.
  - No `unwrap()`, `panic!()`, or `todo!()` in non-test code.
  - Schema changes need a **new** SQLx migration in `backend/migrations/`.
    Never edit a migration that is already merged.
  - Follow the module layout in `backend/STRUCTURE.md` and add unit/integration tests.
  - Keep `soocify-core` extension-friendly via `CoreExtension` without coupling to private add-ons.
- **Frontend** (Next.js, React, Tailwind):
  - Use Tailwind and the components in `@/components/ui`. No MUI or other UI kits.
  - Keep server data in React Query hooks under `src/hooks`.
- **Dependencies**: only add one with a clear reason in the PR description.
- **Secrets**: never commit keys or `.env` files. Add new variables, empty, to `.env.example`.
- **No unrelated changes**: reformatting or renaming outside your change makes review harder and will be asked to be split out.

## Running it locally & before opening a PR

See [docs/development.md](docs/development.md). Before opening a PR (or pushing updates to a fork), run the one-command local verification runner:

```bash
./scripts/test-all.sh                # all offline checks: Rust fmt/clippy/tests, frontend lint/type-check/test/build, LICENSE/CODEOWNERS, migrations, leak check
./scripts/test-all.sh --skip-build   # same offline checks, skipping yarn build for fast iteration
./scripts/test-all.sh --live-db      # also run migrate (x2), seed (x2), and Rust live API E2E tests against PostgreSQL
./scripts/test-all.sh --e2e          # also run Playwright browser end-to-end tests (yarn test:e2e)
```

You can also run individual suites directly:

- **Backend (Rust)** (from `backend/`):
  ```bash
  cargo fmt --all -- --check
  cargo clippy --workspace --all-targets -- -D warnings
  cargo test --workspace
  # Live API E2E tests (requires PostgreSQL):
  cargo test --workspace --test api_e2e -- --ignored --test-threads=1
  ```
- **Frontend** (from `frontend/`):
  ```bash
  yarn lint
  yarn type-check
  yarn test
  yarn build
  yarn test:e2e   # Playwright browser tests (requires API + web app running)
  ```

New behaviour needs tests:

- **Backend:** a `#[cfg(test)]` unit test beside the code, an integration test in `backend/tests/`, or a live API E2E test (`api_e2e`).
- **Frontend logic** (pure functions, editor operations, helpers): a Vitest test (`*.test.ts`), run with `yarn test`.
- **User-facing flows:** a Playwright test in `frontend/e2e/`, run with `yarn test:e2e`.

### When you open a PR from a fork

1. Your first PR waits for a maintainer to approve running the workflows (once per contributor).
2. The PR is labelled by area, and first-time contributors get a welcome comment listing the required checks.
3. Fork PRs never receive repository secrets: workflows run read-only, so your code can build and test safely without accessing secrets.
4. The following automated checks run on every PR (including fork PRs):
   - **CI**: Backend Rust (`fmt`, `clippy`, workspace tests, `migrate`, `seed`, live API E2E), Frontend (`yarn lint`, `yarn type-check`, `yarn test`, `yarn build`), Security audit / migrations / Docker Compose config, Playwright browser E2E, and Docker image builds.
   - **PR rules**: Conventional Commits title validation, PR template & checklist completeness, reviewable PR size limit, TruffleHog secret scanning, dependency vulnerability review, and the **License, CODEOWNERS & immutable migrations** guard.
   - **Leak check**: Open-core boundary and secret leak check (blocks forbidden private paths/imports, `.env` files, private keys, secret patterns, and local machine paths).
   - **CodeQL**: Static security analysis for `javascript-typescript` and `actions` workflows.
   - **Dependabot**: Automated weekly/monthly dependency update PRs for Cargo (`/backend`), npm (`/frontend`), Dockerfiles, and GitHub Actions.
5. The AI review posts a summary (✅ / ⚠️ / ❌) with the reason for any blocking issue. A maintainer makes the final decision.

## Reporting bugs and security issues

Use the issue templates for bugs and features. Report security problems
privately, as described in [SECURITY.md](SECURITY.md) (do **not** open a public issue).

## Contributor License Agreement (CLA) & Licensing

By submitting a pull request, patch, or other contribution to Soocify, you certify and agree that:

1. **Originality & Authority**: Your contribution is your original work (or you have the legal right to submit it on behalf of your employer/rights holder).
2. **Public License**: Your contribution is licensed to the public under this repository's license ([PolyForm Noncommercial 1.0.0](LICENSE)).
3. **Commercial Grant**: You grant Soocify a perpetual, worldwide, non-exclusive, royalty-free, irrevocable copyright and patent license to use, modify, redistribute, and offer your contribution under Soocify's commercial and enterprise licenses (including hosted SaaS offerings).
4. **Trademarks**: This agreement does not grant rights to use Soocify's trademarks, logos, or brand names except as required to describe the origin of the software.
5. **Code of Conduct**: You agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
