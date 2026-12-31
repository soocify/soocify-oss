# Configuration

All server settings live in `backend/.env`; start from
[`backend/.env.example`](../backend/.env.example). Only the **Required** block is
needed to boot. Every other block is optional, and a network or feature without keys
stays hidden.

## Required

| Variable | Meaning |
|---|---|
| `PORT` | API port (default 3001) |
| `API_URL` | Public URL of the API, e.g. `https://api.example.com` |
| `FRONTEND_URL` | Public URL of the web app, used in emails and redirects |
| `CORS_ORIGINS` | Comma-separated origins allowed to call the API |
| `DB_HOST` `DB_PORT` `DB_USERNAME` `DB_PASSWORD` `DB_NAME` (or `DATABASE_URL`) | Postgres 16 |
| `JWT_SECRET` `JWT_REFRESH_SECRET` | Signing keys for sessions |
| `ENCRYPTION_KEY` | 64 hex characters; encrypts stored channel tokens and AI provider keys. Never change it once set |
| `WORKSPACE_NAME` `WORKSPACE_TYPE` `ADMIN_EMAIL` `ADMIN_PASSWORD` | Initial self-hosted workspace & admin user created by `soocify-cli seed` |

## Optional groups

| Group | Variables | Enables |
|---|---|---|
| Email | `SMTP_*` | Invitations, password reset, notifications |
| Media storage | `R2_*` or `S3_*`, `LOCAL_UPLOADS_DIR`, `STORAGE_LIMIT_GB` | Uploads and the media library (set `STORAGE_LIMIT_GB=0` for unlimited) |
| AI | `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY` (or **Settings → AI Providers**) | AI Studio, AI Chat, captions, and Inbox AI replies |
| Meta | `FACEBOOK_*`, `INSTAGRAM_*`, `THREADS_*`, `WHATSAPP_*`, `META_WEBHOOK_VERIFY_TOKEN` | Facebook, Instagram, Threads, WhatsApp |
| Google | `GOOGLE_*`, `YOUTUBE_API_KEY` | YouTube, Google Business, Google sign-in |
| X | `TWITTER_*`, `X_*` | X (Twitter) publishing and webhooks |
| LinkedIn | `LINKEDIN_*` | Profiles and company pages |
| Others | `TIKTOK_*`, `PINTEREST_*`, `MASTODON_*`, `BLUESKY_SERVICE_URL`, `DISCORD_*` | Those networks |
| Meta Ads | `META_ADS_ENABLED`, `META_ADS_API_VERSION` | Facebook and Instagram ads on the workspace's connected Facebook Page (uses `FACEBOOK_APP_ID`; no separate app): ad accounts, campaigns with results, the campaign builder (targeting, audiences, pixels, image, video or existing-post ads), launch, pause, budgets and boosting a published post, all within the workspace's spend limits. Set `META_ADS_ENABLED=true` only after Meta approves `ads_read` and `ads_management` for your app, then reconnect Facebook. `META_ADS_API_VERSION` defaults to `v23.0`. |
| TikTok Ads | `TIKTOK_ADS_APP_ID`, `TIKTOK_ADS_SECRET` | TikTok Ads: connect advertiser accounts, see results, build Traffic or Reach video campaigns, launch, pause and change budgets within the workspace's spend limits. Needs a **TikTok for Business** developer app (not the Login Kit app used to post) with Ad account management, Ads management, Reporting and Creative management; advertiser redirect URL `<API_URL>/api/v1/ads/connect/tiktok/callback`. |
| LinkedIn Ads | `LINKEDIN_ADS_CLIENT_ID`, `LINKEDIN_ADS_CLIENT_SECRET`, `LINKEDIN_ADS_API_VERSION` | LinkedIn Ads: connect ad accounts, see results, build, launch, pause and change budgets within the workspace's spend limits. Needs its own LinkedIn app with only the **Advertising API** product; redirect URL `<API_URL>/api/v1/ads/connect/linkedin/callback`. Google, Pinterest and Snapchat ads are not in this backend yet. |
| Extras | `SHORT_LINK_BASE_URL`, `UNSPLASH_ACCESS_KEY`, `GIPHY_API_KEY`, `JAMENDO_CLIENT_ID`, `SCRAPER_*`, `FFMPEG_PATH` | Short links, stock media, music, competitor scraping, video tools |

## Web app (`frontend/.env.local`)

| Variable | Meaning |
|---|---|
| `NEXT_PUBLIC_API_URL` | API base URL including `/api/v1` |
| `NEXT_PUBLIC_SOCKET_URL` | API origin, for live updates |
| `NEXT_PUBLIC_SITE_URL` | Public URL of the web app |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | Optional "Sign in with Google" |
| `NEXT_PUBLIC_PRIVACY_URL` `NEXT_PUBLIC_TERMS_URL` | Your policy pages, linked at signup |
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | Optional Google Analytics |
| `NEXT_PUBLIC_DISCORD_URL` | Optional community link in the sidebar |

These values are compiled into the bundle, so rebuild after changing them.

## Connecting social networks

Each network needs a developer app that you create in its console:

1. Create the app, and add the product or permissions Soocify needs (publishing,
   comments, messages, insights).
2. Register the callback URL. It must match the matching `*_REDIRECT_URI` exactly,
   for example `https://api.example.com/api/v1/social-accounts/facebook/callback`.
3. Put the app ID and secret in `backend/.env` and restart the API.
4. **Meta webhooks** (instant inbox for Facebook, Instagram and WhatsApp): set the callback to
   `<API_URL>/api/v1/webhooks/meta`, and the verify token to `META_WEBHOOK_VERIFY_TOKEN`.
   Subscribe the Page fields `feed` and `messages`, and the Instagram fields `comments`
   and `messages`. For WhatsApp, subscribe the
   `messages` field on the **whatsapp_business_account** object; without it, no
   messages arrive.

Networks without webhooks are polled every 10 minutes. Webhook networks also get an
hourly catch-up pass, and a 6-hour catch-up when the API starts.

Most networks start your app in development mode, where only accounts you add as testers
can connect. Submit the app for review before inviting other people.
