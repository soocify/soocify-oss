# Connecting networks

Every network needs **its own developer app**, created in that network's console. Soocify
uses your app to sign in, publish and read comments and messages. A network with no keys in
`backend/.env` stays hidden in the app.

> The variable names and the full list are in [Configuration](https://github.com/soocify/soocify-oss/blob/main/docs/configuration.md#connecting-social-networks). This page adds the practical steps and gotchas.

## The same four steps for every network

1. **Create the app** in the network's developer console, and add the products/permissions for publishing, comments, messages and insights.
2. **Register the callback URL** exactly as below: same scheme, host, path, no trailing slash.
3. **Put the app ID and secret** in `backend/.env`, then restart the API.
4. In Soocify, open **Social accounts → Connect** and sign in.

**Callback URL pattern**

```
<API_URL>/api/v1/social-accounts/<platform>/callback
```

For example, with `API_URL=https://api.example.com`:
`https://api.example.com/api/v1/social-accounts/facebook/callback`

| Platform | `<platform>` | `.env` variables (start with) | Webhook URL (instant inbox) |
|---|---|---|---|
| Facebook Pages | `facebook` | `FACEBOOK_*` / `META_*` | `<API_URL>/api/v1/webhooks/meta` |
| Instagram | `instagram` | `INSTAGRAM_*` | `<API_URL>/api/v1/webhooks/meta` |
| WhatsApp Business | `whatsapp` | `WHATSAPP_*` | `<API_URL>/api/v1/webhooks/meta` |
| Threads | `threads` | `THREADS_*` | `<API_URL>/api/v1/webhooks/threads` |
| X (Twitter) | `twitter` | `TWITTER_*`, `X_*` | `<API_URL>/api/v1/webhooks/x` |
| LinkedIn | `linkedin` | `LINKEDIN_*`, `LINKEDIN_COMMUNITY_*` | `<API_URL>/api/v1/webhooks/linkedin` |
| TikTok | `tiktok` | `TIKTOK_*` | `<API_URL>/api/v1/webhooks/tiktok` |
| YouTube | `youtube` | `YOUTUBE_*` | `<API_URL>/api/v1/webhooks/youtube` |
| Pinterest | `pinterest` | `PINTEREST_*` | polling |
| Google Business Profile | `google_business` | `GOOGLE_BUSINESS_*` | polling |
| Mastodon | `mastodon` | `MASTODON_*` | polling |
| Discord | `discord` | `DISCORD_*` (bot token too) | — |
| Bluesky | — | `BLUESKY_SERVICE_URL` (no app needed; sign in with an app password) | polling |

Networks without webhooks are checked every 10 minutes. Webhook networks also get an
hourly catch-up, plus one 6 hours back when the API starts, so nothing is missed.

## Before you start

- **Use HTTPS.** Most networks refuse `http://` callbacks other than `localhost`. For local testing, use a tunnel or a dev domain with a certificate.
- **Your app starts in development/test mode.** Only accounts you add as testers or developers can connect. Submit it for review before inviting anyone else.
- **Reviewers want policy pages.** Set `NEXT_PUBLIC_PRIVACY_URL` and `NEXT_PUBLIC_TERMS_URL` to real pages first. Meta, Google and TikTok check them.
- **Review takes time.** Plan days to weeks per network. Record a short screen video of the flow each permission is used for; reviewers usually ask for one.

## Network notes

### Meta (Facebook, Instagram, WhatsApp)
- One Meta app can cover Facebook, Instagram and WhatsApp.
- **Webhooks:** callback `<API_URL>/api/v1/webhooks/meta`, verify token = `META_WEBHOOK_VERIFY_TOKEN`. Subscribe to:
  - the Page fields `feed` and `messages`;
  - the Instagram fields `comments` and `messages`;
  - for **WhatsApp**, the `messages` field on the **whatsapp_business_account** object. Without it, no messages arrive.
- Instagram connects with **Instagram Login** (permissions `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_comments`, `instagram_business_manage_messages`, `instagram_business_manage_insights`). In the Meta app add the **Instagram** product, open *API setup with Instagram login*, and copy *its* app ID and secret into `INSTAGRAM_APP_ID` / `INSTAGRAM_APP_SECRET`. They differ from the Facebook app ID.
- Instagram must be a **Business or Creator** account. A Facebook Page is not needed; accounts already linked to a Page you connected can also be added with **Instagram via Facebook**.

### X (Twitter)
- Use **OAuth 2.0** in the developer portal, with the app type "Web App" and the callback above.
- What you can publish and read depends on your X API access tier.

### LinkedIn
- **Sign In with LinkedIn** (`LINKEDIN_*`) covers personal profiles.
- **Company pages** need the **Community Management API** product (`LINKEDIN_COMMUNITY_*`). LinkedIn approves this separately.

### TikTok
- Uses the **Content Posting API**.
- Until your app is audited, TikTok only allows limited posting. Set `TIKTOK_POST_MODE=inbox` to send videos to the creator's TikTok inbox to finish there. After the audit, set `TIKTOK_APP_AUDITED=true` and `TIKTOK_POST_MODE=direct`.

### YouTube and Google Business Profile
- Create OAuth credentials in Google Cloud and enable the **YouTube Data API v3** or the **Business Profile APIs**.
- While the OAuth consent screen is in "Testing", only test users can connect, and their tokens expire after 7 days. Publish the consent screen to avoid that.

### Mastodon
- Register an application on the instance you want to post to, with scopes `read write push`.

### Discord
- Create an application with a **bot**. Put the bot token in `DISCORD_BOT_TOKEN`, then invite the bot to your server from Soocify.

## See which permissions Soocify asks for

The API lists the scopes it requests per platform:
`GET <API_URL>/api/v1/social-accounts/platforms/scopes`. Request exactly those in your app.

Still stuck? See [[Troubleshooting]].
