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
| Rust backend passes `fmt`, `clippy -D warnings`, unit/integration tests, and fresh DB `migrate` + `seed` | `CI / Backend Rust` |
| Frontend lints, typechecks, and builds | `CI / Frontend` |
| Browser end-to-end tests pass | `CI / Browser end-to-end` |
| Docker images build | `CI / Docker` |
| No private `ee/` paths, secrets, or local machine paths | `Leak Check` |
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

## Running it locally

See [docs/development.md](docs/development.md). Before pushing, run the same checks CI runs:

```bash
cd backend  && cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
cd frontend && yarn lint && npx tsc --noEmit -p tsconfig.json && yarn build
```

New behaviour needs tests: a `#[cfg(test)]` unit test beside the code, an integration test in `backend/tests/`, or a browser test in `frontend/e2e/` for user-facing flows.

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
