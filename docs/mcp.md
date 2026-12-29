# MCP server: use Soocify from Claude and other AI assistants

Soocify includes a [Model Context Protocol](https://modelcontextprotocol.io) server.
Connect an assistant such as Claude, ChatGPT, Cursor or any other MCP client, and it can
read your calendar and analytics, write drafts, queue and schedule posts, generate
captions and images, and manage ad campaigns. Every call acts inside one workspace,
with only the permissions you grant.

- **Endpoint:** `<API_URL>/api/v1/mcp` (for example `http://localhost:3001/api/v1/mcp`)
- **Transport:** Streamable HTTP, JSON-RPC over `POST`. The server does not stream, so a `GET` with
  `Accept: text/event-stream` answers `405` and clients carry on over `POST`.
- **Auth:** `Authorization: Bearer <API key>`, or OAuth 2.1 with dynamic client
  registration for clients that sign in through the browser.
- **Discovery:** open the endpoint in a browser to see the server name, protocol
  version and tool list (no key needed).

## 1. Create an API key

In the app go to **Settings → Developer / API → New API key**. Click **Select what an AI assistant needs**
to grant the usual set of scopes in one click, or tick scopes one by one. The key is shown
**once**. Copy it into a password manager.

Keys are read-only (`posts:read`) unless you add scopes. A tool whose scope the key
lacks returns an error that names the missing scope, and nothing happens.

| Scope | Lets the assistant |
|---|---|
| `posts:read` | read posts, plans and the workspace |
| `posts:write` | create drafts and edit posts |
| `posts:schedule` | schedule posts to go out |
| `categories:read` / `categories:update` | read categories, add posts to their queues |
| `social_accounts:read` | list connected channels |
| `analytics:read`, `competitors:read` | read analytics and competitor posts |
| `ads:read` / `ads:write` | read and change ad campaigns (`ads:write` can spend money) |
| `ai:read` / `ai:write` | read and start AI generations |
| `media:write` | upload files to the media library |
| `links:write` | create short links |
| `social_accounts:write` | manage Discord servers (channels, roles, moderation) |

Revoke a key at any time on the same page. Revoked keys stop working immediately.

## 2. Connect your AI provider or assistant

Replace `http://localhost:3001/api/v1/mcp` with your public HTTPS URL (for example `https://api.yourdomain.com/api/v1/mcp`) when connecting cloud-hosted assistants.

### Anthropic Claude

#### Claude Code CLI
```bash
claude mcp add --transport http soocify http://localhost:3001/api/v1/mcp \
  --header "Authorization: Bearer YOUR_SOOCIFY_API_KEY"
```

#### Claude Desktop (`claude_desktop_config.json`)
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "soocify": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:3001/api/v1/mcp",
        "--header",
        "Authorization: Bearer ${SOOCIFY_KEY}"
      ],
      "env": { "SOOCIFY_KEY": "YOUR_SOOCIFY_API_KEY" }
    }
  }
}
```

#### Claude.ai (Web / Mobile — OAuth 2.1)
1. Open **Settings → Connectors → Add custom connector**.
2. Paste `https://api.yourdomain.com/api/v1/mcp` (requires public HTTPS).
3. Claude discovers `<API_URL>/.well-known/oauth-protected-resource`, registers dynamically, and opens Soocify's `/oauth/authorize` consent screen where you choose a workspace.

#### Anthropic Messages API (programmatic)
```bash
curl https://api.anthropic.com/v1/messages \
  -H "x-api-key: $ANTHROPIC_API_KEY" \
  -H "anthropic-version: 2023-06-01" \
  -H "anthropic-beta: mcp-client-2025-04-04" \
  -H "content-type: application/json" \
  -d '{
    "model": "claude-3-5-sonnet-latest",
    "max_tokens": 1024,
    "mcp_servers": [{
      "type": "url",
      "url": "https://api.yourdomain.com/api/v1/mcp",
      "name": "soocify",
      "authorization_token": "YOUR_SOOCIFY_API_KEY"
    }],
    "messages": [{"role": "user", "content": "List my scheduled posts for this week."}]
  }'
```

---

### OpenAI / ChatGPT

#### ChatGPT (Custom Connector — OAuth 2.1)
1. In ChatGPT, go to **Settings → Connectors → Create** (Developer Mode / Pro / Team / Enterprise).
2. Enter your public HTTPS endpoint `https://api.yourdomain.com/api/v1/mcp` and select **OAuth**.
3. Sign in on Soocify's `/oauth/authorize` consent screen and approve access.

#### OpenAI Responses API (programmatic)
```bash
curl https://api.openai.com/v1/responses \
  -H "Authorization: Bearer $OPENAI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-4o",
    "tools": [{
      "type": "mcp",
      "server_label": "soocify",
      "server_url": "https://api.yourdomain.com/api/v1/mcp",
      "headers": { "Authorization": "Bearer YOUR_SOOCIFY_API_KEY" },
      "require_approval": "never"
    }],
    "input": "Draft three LinkedIn post ideas based on my recent analytics."
  }'
```

#### OpenAI Codex CLI (`~/.codex/config.toml`)
```toml
[mcp_servers.soocify]
url = "http://localhost:3001/api/v1/mcp"
bearer_token_env_var = "SOOCIFY_API_KEY"
```

---

### Google Gemini & Antigravity

#### Gemini CLI (`~/.gemini/settings.json`)
```json
{
  "mcpServers": {
    "soocify": {
      "httpUrl": "http://localhost:3001/api/v1/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_SOOCIFY_API_KEY"
      }
    }
  }
}
```

#### Antigravity
Add the same `soocify` entry (`httpUrl` + `Authorization: Bearer ...` header) to your Antigravity MCP server configuration, then ask the agent to list or draft Soocify posts directly.

---

### Cursor, Windsurf, and VS Code (GitHub Copilot)

#### Cursor (`.cursor/mcp.json` or `~/.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "soocify": {
      "url": "http://localhost:3001/api/v1/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_SOOCIFY_API_KEY"
      }
    }
  }
}
```

#### Windsurf (`~/.codeium/windsurf/mcp_config.json`)
```json
{
  "mcpServers": {
    "soocify": {
      "serverUrl": "http://localhost:3001/api/v1/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_SOOCIFY_API_KEY"
      }
    }
  }
}
```

#### VS Code / GitHub Copilot (`.vscode/mcp.json`)
```json
{
  "servers": {
    "soocify": {
      "type": "http",
      "url": "http://localhost:3001/api/v1/mcp",
      "headers": {
        "Authorization": "Bearer ${input:soocify-api-key}"
      }
    }
  },
  "inputs": [
    {
      "id": "soocify-api-key",
      "type": "promptString",
      "description": "Soocify API key (from Settings -> Developer)",
      "password": true
    }
  ]
}
```

---

### Built-in AI Studio & AI Chat (OpenAI, Gemini, Anthropic, Ollama, OpenRouter, Groq)

To power Soocify's **built-in** AI Studio, AI Chat, and Inbox AI features with your own provider key (without restarting the server):
1. Open **Settings → AI Providers** (`/settings?section=ai-providers`) as a workspace admin.
2. Paste your **OpenAI**, **Google Gemini**, or **Anthropic** API key and click **Save AI provider settings** (stored encrypted with AES-256-GCM; never shown again).
3. For **Ollama**, **OpenRouter**, **Groq**, or any OpenAI-compatible proxy, enter its URL in the OpenAI **Base URL** field (for example `http://localhost:11434/v1` for local Ollama or `https://openrouter.ai/api/v1` for OpenRouter) along with the model name.

Environment variables (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`) in `backend/.env` continue to work as automatic fallbacks when no workspace key is saved.

---

### Plain HTTP (any language or custom agent)

```bash
KEY=YOUR_SOOCIFY_API_KEY
URL=http://localhost:3001/api/v1/mcp

curl -s $URL -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

curl -s $URL -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call",
       "params":{"name":"create_post","arguments":{"content":"Hello from MCP"}}}'
```

## 3. Try it

Ask your assistant things like:

- *"What's scheduled for next week, and which channel has the fewest posts?"*
- *"Draft three Instagram captions for our new oat latte and save them as drafts."*
- *"Put this post in the Product spotlight queue."*
- *"Which of last month's posts got the best engagement rate? Why do you think?"*
- *"Pause the Black Friday campaign and show me yesterday's ad spend."*

Assistants should confirm before anything public or anything that costs money:
`schedule_post`, `launch_ad_campaign`, `update_ad_budget` and `boost_post`. The server
also enforces the workspace's ad spend limits (`get_ad_spend_limits`).

## Tools

### Workspace & accounts

| Tool | Scope | What it does |
|---|---|---|
| `list_social_accounts` | `social_accounts:read` | List the social accounts connected to this Soocify organization, with their platform and display name. |
| `get_workspace` | `posts:read` | The workspace's name, timezone and current local time. |

### Posts & publishing

| Tool | Scope | What it does |
|---|---|---|
| `get_published_post` | `posts:read` | For a post that has gone out: each platform's copy, its current text, its link, and whether it can still be edited there (and why not). |
| `edit_published_post` | `posts:write` | Change a live post on one platform: its text (caption, description, hashtags), and on YouTube and Pinterest its title, on Pinterest its link. |
| `list_posts` | `posts:read` | List posts by status. |
| `create_post` | `posts:write` | Write a new post and save it as a draft. |
| `list_categories` | `categories:read` | List content categories: the buckets that carry their own posting times. |
| `queue_post` | `categories:update` | Put an existing post into a category queue, so it publishes in that category's next free slot. |
| `schedule_post` | `posts:schedule` | Write a post and schedule it for a specific time on specific accounts. |
| `list_content_plans` | `posts:read` | The content calendar: slots someone has planned to fill, and whether a post has been written for each. |
| `create_content_plan` | `posts:write` | Plan a slot on the calendar — a date, and what should go there — without writing the post yet. |

### Analytics & competitors

| Tool | Scope | What it does |
|---|---|---|
| `get_analytics` | `analytics:read` | Performance across the connected accounts: impressions, reach, engagement and the rest, for a date range. |
| `get_post_analytics` | `analytics:read` | How one published post performed, per platform it went out on. |
| `list_competitors` | `competitors:read` | The competitor accounts this organization tracks, with their platform and handle. |
| `get_competitor_posts` | `competitors:read` | Recent public posts from one tracked competitor, with the reaction each drew. |

### Ads

| Tool | Scope | What it does |
|---|---|---|
| `list_ad_platforms` | `ads:read` | Ad platforms Soocify can run (Meta, Google Ads, TikTok, LinkedIn, Pinterest, Snapchat), which are connected for this workspace, and which still need a person to connect them on the Ads page. |
| `list_ad_accounts` | `ads:read` | List the ad accounts this organization can spend from on one platform, with their currency and status. |
| `list_ad_campaigns` | `ads:read` | Campaigns in one ad account with their spend, impressions, clicks, reach and results. |
| `get_ad_spend_limits` | `ads:read` | The workspace's ad spend limits (daily, monthly, per campaign, currency) and whether AI assistants may launch ads. |
| `search_ad_targeting` | `ads:read` | Find Meta targeting options by name: interests (e.g. |
| `create_ad_campaign` | `ads:write` | Build a complete Meta (Facebook + Instagram) ad campaign: campaign, audience and ad. |
| `search_ad_locations` | `ads:read` | Find location ids (cities, regions) by name on Google Ads, TikTok or LinkedIn, for create_platform_ad_campaign targeting.locationIds. |
| `create_platform_ad_campaign` | `ads:write` | Build a campaign on Google Ads, TikTok, LinkedIn, Pinterest or Snapchat (for Meta use create_ad_campaign). |
| `launch_ad_campaign` | `ads:write` | Start (or resume) a paused campaign on any platform. |
| `pause_ad_campaign` | `ads:write` | Stop a campaign spending, on any platform. |
| `update_ad_budget` | `ads:write` | Change a campaign's daily budget (Meta also lifetime). |
| `get_ad_insights` | `ads:read` | Results for a Meta ad account (act_…), campaign, ad set or ad: spend, impressions, reach, clicks, CTR, CPC, CPM, frequency and actions. |
| `boost_post` | `ads:write` | Put a daily budget behind a post already published to Facebook, for a number of days. |

### AI generation & media

| Tool | Scope | What it does |
|---|---|---|
| `generate_caption` | `ai:write` | Write post text with Soocify's AI, in the organization's brand voice (its AI profile, template and, if given, the category's direction). |
| `generate_image` | `ai:write` | Generate an image for a post, in the brand's style. |
| `generate_video` | `ai:write` | Generate a short video clip from a prompt, or animate an existing image. |
| `enhance_image` | `ai:write` | Improve an existing image: upscale, denoise, remove the background, relight, or outpaint it to another aspect. |
| `upload_media` | `media:write` | Save an image, video, PDF or slide deck (.pptx) into the organization's Soocify media library (its cloud storage), so it can be attached to posts. |
| `get_generation` | `ai:read` | Check an AI generation started by generate_caption, generate_image, generate_video or enhance_image. |

### Links

| Tool | Scope | What it does |
|---|---|---|
| `shorten_link` | `links:write` | Shorten a URL so clicks through it are counted. |

### Discord

| Tool | Scope | What it does |
|---|---|---|
| `discord_list_servers` | `social_accounts:read` | Discord servers connected to this workspace, with each one's default posting channel and whether server management (channels, roles, rules, AutoMod, moderation) is allowed. |
| `discord_list_channels` | `posts:read` | Text and announcement channels in a connected Discord server. |
| `discord_set_default_channel` | `social_accounts:write` | Change the channel posts to this Discord server go to when no channel is chosen. |
| `discord_send_message` | `posts:write` | Send a message to a Discord channel right now, as the Soocify bot. |
| `discord_recent_messages` | `posts:read` | The latest messages in a Discord channel, newest first. |
| `discord_manage_message` | `posts:write` | Edit, delete, pin or unpin a message in a Discord channel. |
| `discord_events` | `posts:write` | List, create or cancel scheduled events in a Discord server. |
| `discord_server_stats` | `analytics:read` | Members, members online, boosts, channels and roles of a Discord server. |
| `discord_find_members` | `social_accounts:read` | Search a Discord server's members by name, to get the user id moderation needs. |
| `discord_moderate` | `social_accounts:write` | Moderate a member of a Discord server: timeout, remove_timeout, kick, ban, unban, add_role or remove_role. |
| `discord_server_structure` | `social_accounts:read` | Every category and channel in a Discord server, in order, with topics, slowmode and which are private. |
| `discord_manage_channel` | `social_accounts:write` | Create, edit or delete a channel or category in a Discord server. |
| `discord_channel_access` | `social_accounts:write` | Allow or deny permissions for one role (or @everyone when roleId is omitted) in one channel or category, or reset them to the server default. |
| `discord_manage_role` | `social_accounts:write` | Create, edit or delete a role in a Discord server, with a colour and permissions. |
| `discord_post_rules` | `social_accounts:write` | Write the server rules: makes a read-only #rules channel if there is none (or uses channelId), posts the numbered rules as one pinned message, and replaces that message when run again. |
| `discord_automod` | `social_accounts:write` | List, create or delete Discord AutoMod rules, which block messages instantly inside Discord. |
| `discord_update_server` | `social_accounts:write` | Change a Discord server's name, description, icon (an image URL), verification level, or the channel where Discord posts join messages. |
| `discord_create_invite` | `posts:write` | Make an invite link to a Discord server. |

## Safety model

- A key belongs to **one workspace**, so a tool can never reach another workspace's data.
- **Scopes are checked on every call.** Read-only keys cannot write.
- Writes made through MCP appear in the app like any other change, and teammates
  see them live.
- `create_post` saves a **draft**. Nothing is published until a person, or a key
  with `posts:schedule`, schedules it.
- Every call is metered per key (tool name, success, time taken) for usage reporting.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `401 Send your API key as: Authorization: Bearer sk_…` | Header missing or misspelled |
| `401` with a valid-looking key | Key revoked or expired. Create a new one |
| Tool result says a scope is missing | Create a key with that scope |
| Client reports "server does not support SSE" | Use the `http` transport, not `sse` |
| Browser connector cannot reach the server | The API must be on public HTTPS, and `API_URL` must match it |

Source: `backend/crates/core/src/modules/mcp/` defines every tool, scope check, and
JSON-RPC handler, and `backend/crates/core/src/modules/mcp_oauth/` implements RFC 9728
discovery and OAuth 2.1 + PKCE dynamic client registration. The live PostgreSQL E2E
tests in `backend/tests/api_e2e.rs` exercise the handshake, tool listing, scope checks,
and tool calls.
