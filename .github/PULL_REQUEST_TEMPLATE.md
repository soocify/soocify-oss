<!-- Title format: type(scope): summary, e.g. "fix(inbox): keep WhatsApp replies in order" -->

## What
<!-- What does this PR change? -->

## Why
<!-- The problem it solves. Link the issue: "Closes #123". -->

## How it was tested
<!-- Commands you ran, screens you checked, tests you added. -->

## Screenshots
<!-- For UI changes: before and after. Delete this section otherwise. -->

## Checklist
- [ ] One focused change; nothing unrelated mixed in
- [ ] Backend (Rust): `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, and `cargo test --workspace` pass; new logic has tests
- [ ] Frontend: `yarn lint`, `yarn type-check`, `yarn test`, and `yarn build` pass; UI uses Tailwind and `@/components/ui`
- [ ] Database changes come with a new migration under `backend/migrations/` (existing migrations untouched)
- [ ] No secrets, `.env` files, or personal/local paths committed
- [ ] New environment variables are documented in `.env.example`
- [ ] Docs updated if behaviour or setup changed
- [ ] I agree that my contribution is licensed under the repository's `LICENSE` and `CONTRIBUTING.md` terms
