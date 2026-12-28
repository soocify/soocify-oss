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
- [ ] Backend: `npx tsc --noEmit` and `npx jest` pass; new logic has tests
- [ ] Frontend: `npx tsc --noEmit` passes; UI uses Tailwind and `@/components/ui`
- [ ] Database changes come with a new migration (existing migrations untouched)
- [ ] No secrets, `.env` files or personal data committed
- [ ] New environment variables are added to the `.env.example` files
- [ ] Docs updated if behaviour or setup changed
