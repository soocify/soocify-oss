# Troubleshooting

First checks for almost any problem:

```bash
curl <API_URL>/api/v1/system/health                         # API up and database reachable?
docker compose --env-file backend/.env logs -f backend       # API logs
docker compose --env-file backend/.env logs -f frontend      # web app logs
```

When you open an issue, include your version (`git rev-parse --short HEAD`), the steps, and the
log lines around the error, **with secrets removed**.

## Install and start-up

| Symptom | Cause and fix |
|---|---|
| `docker compose up` fails with "Set DB_PASSWORD" | Run Compose with `--env-file backend/.env`, so it can read the database password. |
| API exits right after starting | A required variable is missing: `DB_*`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `ENCRYPTION_KEY`. The log names it. |
| `ENCRYPTION_KEY` rejected | It must be **64 hex characters**: `openssl rand -hex 32`. |
| Login page loads but sign-in says the workspace doesn't exist | Run `soocify-cli migrate`, then `soocify-cli seed`. Both are safe to re-run. |
| Can't log in as admin | Use the `ADMIN_EMAIL` / `ADMIN_PASSWORD` that were in `backend/.env` when you **first** ran `seed`. Changing them later doesn't change an existing user. |
| Web app calls `localhost:3001` on a real server | `NEXT_PUBLIC_*` values are compiled in. Set `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SOCKET_URL`, then **rebuild** the frontend. |
| Browser console shows CORS errors | Add the web app's exact origin (scheme + host + port) to `CORS_ORIGINS`. |

## Live updates

| Symptom | Cause and fix |
|---|---|
| Changes only appear after a refresh | Your proxy isn't passing WebSockets. Forward `Upgrade`/`Connection` headers for `/socket.io/` to the API. Caddy does this automatically; nginx needs it configured. |

## Connecting networks

| Symptom | Cause and fix |
|---|---|
| "redirect_uri mismatch" / "URL blocked" | The callback in the network's app must be exactly `<API_URL>/api/v1/social-accounts/<platform>/callback`. Check `http` vs `https`, `www`, trailing slashes, and that `API_URL` is the public URL. |
| The network doesn't appear in Soocify | Its keys aren't in `backend/.env`, or the API wasn't restarted after adding them. |
| Only my own account can connect | The app is still in development/test mode. Add testers, or submit it for review. |
| Google/YouTube disconnects after a week | The OAuth consent screen is in "Testing", where tokens expire after 7 days. Publish it. |
| Account shows "reconnect needed" | The token expired or was revoked on the network's side, or the password changed. Reconnect it from **Social accounts**. |
| Instagram won't connect | It must be a Business or Creator account. "Invalid platform app" means `INSTAGRAM_APP_ID` is the Facebook app ID: use the Instagram app ID from *Instagram → API setup with Instagram login*. |

See [[Connecting networks]] for each network's setup.

## Publishing

| Symptom | Cause and fix |
|---|---|
| A scheduled post didn't go out | Check the post's error in **Posts**. The scheduler runs inside the API: make sure the API is running, and on a multi-server setup that at least one instance does **not** have `DISABLE_BACKGROUND_JOBS=true`. |
| Video upload fails | Check the network's limits (length, size, aspect ratio). Make sure media storage is configured (`R2_*`, `S3_*` or `LOCAL_UPLOADS_DIR`) and that its public URL is reachable from the internet, because networks download media from it. |
| TikTok posts go to the TikTok inbox instead of publishing | Expected until your app is audited (`TIKTOK_POST_MODE=inbox`). |

## Inbox

| Symptom | Cause and fix |
|---|---|
| Facebook/Instagram/WhatsApp messages arrive late | Webhooks aren't set up, so Soocify is polling every 10 minutes. Set the Meta webhook to `<API_URL>/api/v1/webhooks/meta` and subscribe the fields listed in [[Connecting networks]]. |
| No WhatsApp messages at all | Subscribe the `messages` field on the **whatsapp_business_account** webhook object. |
| Email inbox won't sync | For IMAP/SMTP, check host, port, TLS and that the provider allows IMAP. Gmail and Outlook need app passwords, or use the Google/Microsoft sign-in instead. |

## Email from Soocify

| Symptom | Cause and fix |
|---|---|
| Invitations / password resets never arrive | Set `SMTP_*`. Check the spam folder, and set SPF/DKIM for the sending domain. |

## Media and video editor

| Symptom | Cause and fix |
|---|---|
| Video export or audio clean-up fails | ffmpeg isn't installed or not found. Install it, or set `FFMPEG_PATH`. The Docker image includes it. |
| AI features are greyed out | Add an AI key in **Settings → AI Providers**, or set `OPENAI_API_KEY` / `GEMINI_API_KEY` / `ANTHROPIC_API_KEY`. |

## MCP (AI assistants)

| Symptom | Cause and fix |
|---|---|
| `401 Send your API key as: Authorization: Bearer sk_…` | The header is missing or misspelled. |
| `401` with a valid-looking key | The key was revoked or expired. Create a new one. |
| "missing scope" in a tool result | Create a key with that scope (see [[MCP recipes]]). |
| Client says the server doesn't support SSE | Use the `http` transport, not `sse`. |
| ChatGPT/Claude web connector can't reach it | The API must be on **public HTTPS**, and `API_URL` must match that address. |

Still stuck? Ask in [Discussions](https://github.com/soocify/soocify-oss/discussions), or [open an issue](https://github.com/soocify/soocify-oss/issues/new/choose).
