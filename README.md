<div align="center">

# Soocify

**Source-available social media management, free for personal and non-commercial use.**
Plan, publish and analyse across 13 networks, answer every comment and DM from one inbox,
run ads, and let your AI assistant do the busywork over MCP.

[Soocify Cloud](https://soocify.com) · [Features](#features) · [Demo](#demo) · [Quick start](#quick-start) · [MCP](#use-it-from-your-ai-assistant-mcp) · [Cloud & Pricing](#soocify-cloud--commercial-plans) · [Docs](#documentation) · [Contributing](#contributing)

<img src="docs/demo/soocify-demo.gif" alt="Soocify walkthrough: dashboard, composer, calendar, inbox, analytics" width="900">

</div>

---

## Features

| | |
|---|---|
| **Publishing** | Compose once, tailor per network, then schedule, queue or publish now. Supports images, video, reels, carousels, stories and threads, with live previews. |
| **Networks** | Facebook, Instagram, Threads, X, LinkedIn, TikTok, YouTube, Pinterest, Google Business, Mastodon, Bluesky, Discord, WhatsApp |
| **Calendar & queues** | Day, week and month views, content plans, and categories that publish on a weekly schedule |
| **Unified inbox** | Comments and DMs from every channel, using webhooks where networks offer them and polling elsewhere, with optional AI-suggested replies, a leads board that captures customers who share an email or phone number, and email: connect any mailbox (IMAP/SMTP or Microsoft, Google, Zoho and Yahoo sign-in), email leads with AI-written drafts, and see replies in the inbox |
| **Analytics** | Per-channel and per-post reach, engagement and trends, plus competitor benchmarking |
| **AI Studio** | Captions, images and video from your brand voice, using your own OpenAI or Gemini key |
| **Media studio** | Library with collections, video editor, image editor, captions, screen recorder |
| **Ads** | Create, launch and monitor campaigns on Meta, Google, TikTok, LinkedIn, Pinterest and Snapchat, within spend limits |
| **Teams & agencies** | Workspaces, invitations, custom roles and permissions, approval workflows, and client workspaces |
| **Developer platform** | REST API with scoped keys, outgoing webhooks, and an **MCP server** with 53 tools |
| **Live everywhere** | Every change shows up instantly in every open tab and for every teammate (Postgres triggers → WebSockets) |

The self-hosted edition has **no plans, limits or credits**: every workspace gets every feature.

## Demo

> 🎬 Full-quality video: [`docs/demo/soocify-demo.mp4`](docs/demo/soocify-demo.mp4) (37 s).
> The demo workspace "Northwind Coffee" uses sample data.

### Screenshots

| Dashboard | Composer |
|---|---|
| ![Dashboard](docs/screenshots/dashboard.png) | ![Composer](docs/screenshots/composer.png) |
| **Calendar** | **Unified inbox** |
| ![Calendar](docs/screenshots/calendar.png) | ![Inbox](docs/screenshots/inbox.png) |
| **Posts** | **Analytics** |
| ![Posts](docs/screenshots/posts.png) | ![Analytics](docs/screenshots/analytics.png) |
| **Channel insights** | **Category queues** |
| ![Channel](docs/screenshots/social-accounts.png) | ![Categories](docs/screenshots/categories.png) |
| **Roles & permissions** | **AI assistant integrations (MCP)** |
| ![Roles](docs/screenshots/roles.png) | ![Integrations](docs/screenshots/integrations.png) |
| **Ads** | **Developer: API keys & webhooks** |
| ![Ads](docs/screenshots/ads.png) | ![Developer](docs/screenshots/developer.png) |

## Quick start

Requirements: **Docker**, or Rust 1.88+ & Node 22 + PostgreSQL 16.

```bash
git clone <your fork> soocify && cd soocify
cp backend/.env.example backend/.env     # fill in secrets
docker compose --env-file backend/.env up -d --build

docker compose exec backend soocify-cli migrate  # create the tables
docker compose exec backend soocify-cli seed     # roles, permissions, menu
```

Open **http://localhost:3000/login**, sign in with the seeded admin account
(`ADMIN_EMAIL` / `ADMIN_PASSWORD` from `backend/.env`, defaulting to
`admin@soocify.local` / `ChangeMe123!`), then connect your channels from
**Social accounts**. Each network needs its own developer app; see
[Configuration](docs/configuration.md#connecting-social-networks).

Prefer running without Docker, or deploying for real? See [Self-hosting](docs/self-hosting.md).

## Use it from your AI assistant (MCP)

Soocify is an MCP server. Connect Claude, ChatGPT, Cursor or any MCP client, and ask
for things in plain words:

> *"What's going out next week? Fill the gaps on LinkedIn with three drafts about our
> new roastery tour, then show me last month's best post on Instagram."*

```bash
# 1. In Soocify: Settings → Developer / API → New API key → "Select what an AI assistant needs"
# 2. Claude Code:
claude mcp add --transport http soocify http://localhost:3001/api/v1/mcp \
  --header "Authorization: Bearer sk_..."
```

| Area | Tools |
|---|---|
| Workspace | `get_workspace`, `list_social_accounts` |
| Posts | `list_posts`, `create_post`, `schedule_post`, `queue_post`, `get_published_post`, `edit_published_post`, `list_categories`, `list_content_plans`, `create_content_plan` |
| Insight | `get_analytics`, `get_post_analytics`, `list_competitors`, `get_competitor_posts` |
| AI & media | `generate_caption`, `generate_image`, `generate_video`, `enhance_image`, `get_generation`, `upload_media`, `shorten_link` |
| Ads | `list_ad_platforms`, `list_ad_accounts`, `list_ad_campaigns`, `create_ad_campaign`, `launch_ad_campaign`, `pause_ad_campaign`, `update_ad_budget`, `get_ad_insights`, `boost_post`, … |
| Discord | 18 tools for channels, roles, moderation, events and messages |

Keys are scoped per tool and tied to one workspace, and `create_post` only ever saves a
draft. OAuth lets browser-based connectors sign in without a key. Setup for every
client, the full tool reference and the safety model are in the **[MCP guide](docs/mcp.md)**.

## Documentation

| | |
|---|---|
| [Self-hosting](docs/self-hosting.md) | Docker or bare metal, HTTPS, upgrades, production checklist |
| [Configuration](docs/configuration.md) | Every environment variable, and connecting each social network |
| [MCP server](docs/mcp.md) | Connect AI assistants, scopes, tool reference |
| [Architecture](docs/architecture.md) | How the pieces fit: modules, live updates, background jobs |
| [Development](docs/development.md) | Local setup, tests, migrations, conventions |
| API reference | Swagger UI at `<API_URL>/api/docs` |

## Soocify Cloud & Commercial Plans

Don't want to manage servers, databases, or social platform app reviews yourself — or need Soocify for **business, agency, or commercial use**?

**[Get started on Soocify Cloud → https://soocify.com](https://soocify.com)**

| | Self-Hosted OSS (this repo) | [Soocify Cloud (`soocify.com`)](https://soocify.com) |
|---|---|---|
| **Use case** | Personal, hobby, research, education, non-profit | Businesses, brands, agencies & commercial teams |
| **Hosting & updates** | You self-host (Docker / Rust + Postgres 16) | Fully managed cloud, automatic updates & backups |
| **Social platform apps** | Bring your own Meta / X / TikTok / YouTube developer apps | Pre-approved apps — connect channels in one click |
| **AI Studio & AI Chat** | Bring your own OpenAI / Gemini / Anthropic key | Built-in AI models & credit plans |
| **Support & commercial rights** | Community (GitHub Issues & Discussions) | Commercial licence, subscriptions & priority support |

Explore plans and subscribe directly at **[soocify.com](https://soocify.com)** (or **[soocify.com/#pricing](https://soocify.com/#pricing)**).

## Tech stack

**Backend:** Rust (Axum 0.8 · SQLx · Socketioxide · Tokio · Lettre · Utoipa) · PostgreSQL 16 · ffmpeg
**Frontend:** Next.js 16 · React 19 · TanStack Query · Tailwind CSS
**Quality:** rustfmt · Clippy (`-D warnings`) · Cargo tests · ESLint · TypeScript · Playwright · CodeQL

```
backend/    Rust Cargo workspace (crates/{core,server,cli}), SQLx migrations, integration & parity tests
frontend/   Next.js web app, Playwright tests
docs/       Guides, screenshots, demo video
.github/    CI, leak-check, PR rules, AI review, CodeQL, Dependabot
```

## Contributing

Contributions are welcome! Read **[CONTRIBUTING.md](CONTRIBUTING.md)** first.

**Using an AI coding agent?** Codex, Claude Code, Cursor, Copilot, Gemini and Jules pick up
**[AGENTS.md](AGENTS.md)** automatically: layout, commands, conventions and how to add
modules, migrations, MCP tools and pages. Or open the repo in a **Codespace / Dev Container**
(`.devcontainer/`) to get Rust, Node, ffmpeg and Postgres ready in one step.

In short:

1. Fork the repo, then branch from `main`.
2. Make your change, with tests.
3. Open a PR with a [Conventional Commits](https://www.conventionalcommits.org) title and the template filled in.

Every PR must pass:

- **CI:** lint, typecheck, unit tests, API and browser end-to-end tests, build and Docker images
- **PR rules:** title, description, size, secret scanning, dependency review
- **CodeQL**
- **A maintainer's review**

Claude also reviews each PR automatically and explains anything that blocks it.

Found a security issue? Please follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## License

Soocify is **source-available** under the [PolyForm Noncommercial License 1.0.0](LICENSE).

- **Free** for personal use, study, hobby projects, research, schools, charities and other non-commercial organisations, including self-hosting it for yourself.
- **Not allowed without a commercial licence:** selling it, offering it as a paid or hosted service, or using it in a business.

Need Soocify for your business, agency, or commercial use? Subscribe on **[soocify.com](https://soocify.com)** or reach out at **https://soocify.com** for a commercial licence.
