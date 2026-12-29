# MCP recipes

Soocify is an MCP server, so Claude, ChatGPT, Cursor, Gemini or any MCP client can plan,
draft and schedule your posts. Setup for every client, every tool and the safety model are in the
**[MCP guide](https://github.com/soocify/soocify-oss/blob/main/docs/mcp.md)**. This page
collects ready-made recipes. Add yours!

## Connect in one minute

1. In Soocify: **Settings → Developer / API → New API key → "Select what an AI assistant needs"**. Copy the key: it's shown once.
2. Add the server to your assistant (Claude Code shown; other clients are in the guide):

```bash
claude mcp add --transport http soocify https://api.example.com/api/v1/mcp \
  --header "Authorization: Bearer sk_..."
```

**Pick the smallest scopes that work.** `posts:read` only reads. Add `posts:write` for
drafts. Add `posts:schedule` only if the assistant may schedule posts. Add `ads:write`
only if it may change ads, which can spend money.

## Recipes

### Weekly content plan
> "Look at what's scheduled for the next 7 days with `list_posts`. Find days with no post on LinkedIn or Instagram. For each gap, draft one post about our product updates with `create_post` (drafts only) and list what you made."

Scopes: `posts:read`, `posts:write`, `social_accounts:read`

### Repurpose a winner
> "Use `get_analytics` to find last month's best Instagram post by engagement rate. Write three variations for LinkedIn, X and Threads, adapted to each network's length and tone, and save them as drafts."

Scopes: `analytics:read`, `posts:read`, `posts:write`

### Fill category queues
> "List my categories. Write five posts for the 'Tips' category, then put each one in its queue with `queue_post` so they go out in the next free slots."

Scopes: `categories:read`, `categories:update`, `posts:write`

### Monthly competitor check
> "With `list_competitors` and `get_competitor_posts`, summarise what each competitor posted this month: topics, formats, best-performing posts. Then suggest three ideas we haven't tried."

Scopes: `competitors:read`

### Ads check-in (read-only)
> "Show yesterday's spend and results for every active campaign with `get_ad_insights`. Flag any campaign with a cost per result 50% above its 7-day average. Don't change anything."

Scopes: `ads:read`

### Plan a launch
> "We launch on <date>. Create content-plan slots for the week before and after (teaser, launch day, recap) with `create_content_plan`, one per network, without writing the posts yet."

Scopes: `posts:read`, `posts:write`

## Good habits

- Ask the assistant to **show drafts before scheduling**. `create_post` only ever saves drafts.
- Assistants should confirm before `schedule_post`, `launch_ad_campaign`, `update_ad_budget` and `boost_post`. The server also enforces the workspace's ad spend limits.
- Use **one key per assistant or tool**, so you can revoke one without breaking the rest.
- Everything an assistant changes shows up live in the app for your team.

Something not working? See the MCP section of [[Troubleshooting]].
