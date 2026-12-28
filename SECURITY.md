# Security policy

## Reporting a vulnerability

Please **do not** open a public issue. Report it privately through
**Security → Report a vulnerability** on this repository (GitHub private
vulnerability reporting).

Include what is affected, how to reproduce it, and the impact. We aim to reply
within 3 working days and to fix confirmed issues as quickly as their severity
needs. We will credit you in the release notes unless you ask us not to.

## Supported versions

Security fixes go into the latest release on `main`.

## For self-hosters

- Generate unique `JWT_SECRET`, `JWT_REFRESH_SECRET` and `ENCRYPTION_KEY` values;
  never reuse the examples.
- Serve the app and API over HTTPS.
- Keep Postgres and Redis off the public internet.
