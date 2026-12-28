/**
 * What an AI agent may do with a Soocify account.
 *
 * An MCP client is a model acting on somebody's real accounts, so the rule
 * here is: it can prepare work and read results freely, `schedule_post` is the
 * one tool that arms something, and the AI generation tools spend credits —
 * each says what it costs so the client can ask first.
 */
export interface McpTool {
  name: string;
  description: string;
  /** The API-key scope the caller must hold, checked per tool. */
  scope: string;
  inputSchema: Record<string, any>;
}

export const MCP_TOOLS: McpTool[] = [
  {
    name: 'list_social_accounts',
    description:
      'List the social accounts connected to this Soocify organization, with their platform and display name. Use this first to find the account ids other tools need.',
    scope: 'social_accounts:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_workspace',
    description:
      "The workspace's name, timezone and current local time. Times you schedule without an offset are read in this timezone. Check it before scheduling.",
    scope: 'posts:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_published_post',
    description:
      "For a post that has gone out: each platform's copy, its current text, its link, and whether it can still be edited there (and why not). Facebook, LinkedIn, YouTube, Pinterest, Google Business Profile, Mastodon and Discord can be edited; X only in the first 30 minutes; Instagram, Threads, TikTok, Bluesky and WhatsApp cannot.",
    scope: 'posts:read',
    inputSchema: {
      type: 'object',
      properties: { postId: { type: 'string', description: 'From list_posts.' } },
      required: ['postId'],
      additionalProperties: false,
    },
  },
  {
    name: 'edit_published_post',
    description:
      "Change a live post on one platform: its text (caption, description, hashtags), and on YouTube and Pinterest its title, on Pinterest its link. The change appears publicly at once, so confirm the new wording with the user first. Get postPlatformId from get_published_post. Only the platform named is changed; call once per platform.",
    scope: 'posts:write',
    inputSchema: {
      type: 'object',
      properties: {
        postId: { type: 'string' },
        postPlatformId: { type: 'string' },
        text: { type: 'string', description: 'The full new text. Replaces the old text completely.' },
        title: { type: 'string', description: 'YouTube and Pinterest only.' },
        link: { type: 'string', description: 'Pinterest only.' },
      },
      required: ['postId', 'postPlatformId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_posts',
    description:
      'List posts by status. Use it to see what is scheduled, what is waiting for approval, what has been published, and what failed.',
    scope: 'posts:read',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: [
            'draft',
            'pending_approval',
            'approved',
            'scheduled',
            'published',
            'failed',
          ],
          description: 'Defaults to scheduled.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_post',
    description:
      'Write a new post and save it as a draft. It is NOT published and NOT scheduled — a person reviews it in Soocify and decides. Optionally queue it in a content category at the same time, which schedules it into that category\'s next free slot.',
    scope: 'posts:write',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'The post text.' },
        title: { type: 'string', description: 'Internal title. Not published.' },
        mediaUrls: {
          type: 'array',
          items: { type: 'string' },
          description:
            'URLs of images or video already in Soocify, such as the outputs of a finished generate_image or generate_video.',
        },
        linkUrl: { type: 'string' },
        firstComment: {
          type: 'string',
          description: 'Posted as the first comment right after publishing. Where hashtags usually go.',
        },
        categoryId: {
          type: 'string',
          description: 'Queue it in this category. Omit to leave it as a loose draft.',
        },
        socialAccountIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Which connected accounts it is for. From list_social_accounts.',
        },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_categories',
    description:
      'List content categories: the buckets that carry their own posting times. A post in a category goes out in that category\'s next free slot rather than on a date of its own.',
    scope: 'categories:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'queue_post',
    description:
      'Put an existing post into a category queue, so it publishes in that category\'s next free slot.',
    scope: 'categories:update',
    inputSchema: {
      type: 'object',
      properties: {
        categoryId: { type: 'string' },
        postId: { type: 'string' },
        expiresAt: {
          type: 'string',
          description: 'ISO date. After it, an evergreen post stops being recycled.',
        },
      },
      required: ['categoryId', 'postId'],
      additionalProperties: false,
    },
  },
  {
    name: 'schedule_post',
    description:
      'Write a post and schedule it for a specific time on specific accounts. Unlike create_post this arms a schedule, so it WILL go out at that time without anyone opening Soocify — unless the organization requires approval, in which case it waits for a person. Confirm the time, the wording and the accounts with the user before calling this.',
    scope: 'posts:schedule',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string' },
        title: { type: 'string', description: 'Internal title. Not published.' },
        scheduledFor: {
          type: 'string',
          description:
            "ISO 8601. Either an exact instant with an offset (2026-12-23T12:45:00Z, 2026-12-23T18:30:00+05:45) or a local time without one (2026-12-23T18:30:00), read in timezone.",
        },
        platforms: {
          type: 'array',
          items: { type: 'string' },
          description: 'Social account ids from list_social_accounts.',
        },
        mediaUrls: {
          type: 'array',
          items: { type: 'string' },
          description: 'Image or video URLs, such as the outputs of a finished generation.',
        },
        timezone: {
          type: 'string',
          description:
            "IANA zone the time is meant in, e.g. Asia/Kathmandu. Defaults to the workspace's timezone (get_workspace). Ignored when scheduledFor carries its own offset.",
        },
      },
      required: ['content', 'scheduledFor', 'platforms'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_analytics',
    description:
      'Performance across the connected accounts: impressions, reach, engagement and the rest, for a date range. Use it to answer how something did.',
    scope: 'analytics:read',
    inputSchema: {
      type: 'object',
      properties: {
        startDate: { type: 'string', description: 'ISO date. Defaults to the service default.' },
        endDate: { type: 'string', description: 'ISO date.' },
        socialAccountId: {
          type: 'string',
          description: 'Narrow to one account, from list_social_accounts.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_post_analytics',
    description: 'How one published post performed, per platform it went out on.',
    scope: 'analytics:read',
    inputSchema: {
      type: 'object',
      properties: { postId: { type: 'string' } },
      required: ['postId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_competitors',
    description:
      'The competitor accounts this organization tracks, with their platform and handle.',
    scope: 'competitors:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_competitor_posts',
    description:
      'Recent public posts from one tracked competitor, with the reaction each drew. Use it to see which formats and subjects work in this field.',
    scope: 'competitors:read',
    inputSchema: {
      type: 'object',
      properties: {
        competitorId: { type: 'string', description: 'From list_competitors.' },
        days: { type: 'number', description: 'How far back to look. Defaults to 30.' },
      },
      required: ['competitorId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_content_plans',
    description:
      'The content calendar: slots someone has planned to fill, and whether a post has been written for each.',
    scope: 'posts:read',
    inputSchema: {
      type: 'object',
      properties: {
        startDate: { type: 'string', description: 'ISO date.' },
        endDate: { type: 'string', description: 'ISO date.' },
        isFulfilled: {
          type: 'boolean',
          description: 'Only plans that have, or have not, been turned into a post.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_content_plan',
    description:
      'Plan a slot on the calendar — a date, and what should go there — without writing the post yet. Nothing publishes from a plan; it is a note to whoever fills it.',
    scope: 'posts:write',
    inputSchema: {
      type: 'object',
      properties: {
        plannedDate: { type: 'string', description: 'ISO 8601 date and time.' },
        title: { type: 'string' },
        description: { type: 'string', description: 'What this slot is for.' },
        platforms: {
          type: 'array',
          items: { type: 'string' },
          description: 'Social account ids this slot is meant for.',
        },
        timezone: { type: 'string' },
      },
      required: ['plannedDate'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_ad_platforms',
    description:
      'Ad platforms Soocify can run (Meta, Google Ads, TikTok, LinkedIn, Pinterest, Snapchat), which are connected for this workspace, and which still need a person to connect them on the Ads page.',
    scope: 'ads:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_ad_accounts',
    description:
      'List the ad accounts this organization can spend from on one platform, with their currency and status.',
    scope: 'ads:read',
    inputSchema: {
      type: 'object',
      properties: {
        platform: {
          type: 'string',
          enum: ['meta', 'google', 'tiktok', 'linkedin', 'pinterest', 'snapchat'],
          description: 'Ad platform. Default meta. See list_ad_platforms for which are connected.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_ad_campaigns',
    description:
      'Campaigns in one ad account with their spend, impressions, clicks, reach and results. Use list_ad_accounts first to get an ad account id.',
    scope: 'ads:read',
    inputSchema: {
      type: 'object',
      properties: {
        adAccountId: {
          type: 'string',
          description: 'From list_ad_accounts (Meta ids look like act_1234567890).',
        },
        datePreset: {
          type: 'string',
          description: 'today, yesterday, last_7d, last_30d (the default), this_month, last_month. Meta also takes maximum.',
        },
        platform: {
          type: 'string',
          enum: ['meta', 'google', 'tiktok', 'linkedin', 'pinterest', 'snapchat'],
          description: 'Ad platform. Default meta. See list_ad_platforms for which are connected.',
        },
      },
      required: ['adAccountId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_ad_spend_limits',
    description:
      "The workspace's ad spend limits (daily, monthly, per campaign, currency) and whether AI assistants may launch ads. Read this before planning a campaign: a launch that would go over a limit is refused and the campaign stays paused.",
    scope: 'ads:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'search_ad_targeting',
    description:
      'Find Meta targeting options by name: interests (e.g. "wedding planning"), countries or cities. Returns ids to use in create_ad_campaign targeting.',
    scope: 'ads:read',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['interest', 'country', 'city'] },
        query: { type: 'string' },
      },
      required: ['type', 'query'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_ad_campaign',
    description:
      "Build a complete Meta (Facebook + Instagram) ad campaign: campaign, audience and ad. It is always built PAUSED. Pass launch: true to also start it — that spends real money, so confirm the budget, audience and creative with the user first. Launching is refused if it would break the workspace's spend limits (see get_ad_spend_limits); the campaign then stays paused and launchRefused says why. Budgets are in the ad account's currency. For the creative, either promote a post already on the Facebook Page (existingPostId: its Facebook post id from list_posts) or make a new ad with message, headline, link and imageUrl or videoUrl (+ thumbnailUrl); media can come from upload_media or generate_image.",
    scope: 'ads:write',
    inputSchema: {
      type: 'object',
      properties: {
        adAccountId: { type: 'string', description: 'From list_ad_accounts, e.g. act_123.' },
        name: { type: 'string' },
        objective: {
          type: 'string',
          enum: ['awareness', 'traffic', 'engagement', 'sales'],
          description: 'awareness: reach people. traffic: clicks to a link. engagement: reactions and comments. sales: conversions (needs pixelId and conversionEvent).',
        },
        dailyBudget: { type: 'number', description: 'Per day. Give this or lifetimeBudget.' },
        lifetimeBudget: { type: 'number', description: 'Total over the run. Needs endTime.' },
        startTime: { type: 'string', description: 'ISO 8601. Omit to start when launched.' },
        endTime: { type: 'string', description: 'ISO 8601.' },
        targeting: {
          type: 'object',
          description: 'Who sees it. At least one country or city.',
          properties: {
            countries: { type: 'array', items: { type: 'string' }, description: 'ISO codes, e.g. ["NP"].' },
            cities: {
              type: 'array',
              items: {
                type: 'object',
                properties: { key: { type: 'string' }, radiusKm: { type: 'number' } },
                required: ['key'],
              },
              description: 'City keys from search_ad_targeting (type city).',
            },
            ageMin: { type: 'number', description: '18 to 65. Default 18.' },
            ageMax: { type: 'number', description: '18 to 65. Default 65.' },
            gender: { type: 'string', enum: ['all', 'male', 'female'] },
            interests: {
              type: 'array',
              items: {
                type: 'object',
                properties: { id: { type: 'string' }, name: { type: 'string' } },
                required: ['id'],
              },
              description: 'Interest ids from search_ad_targeting (type interest).',
            },
          },
        },
        placements: {
          description: "'automatic' (recommended), or a list of facebook and/or instagram.",
          oneOf: [
            { type: 'string', enum: ['automatic'] },
            { type: 'array', items: { type: 'string', enum: ['facebook', 'instagram'] } },
          ],
        },
        creative: {
          type: 'object',
          properties: {
            existingPostId: { type: 'string', description: 'Promote this Facebook post instead of making a new ad.' },
            message: { type: 'string', description: 'The primary text.' },
            headline: { type: 'string' },
            description: { type: 'string' },
            link: { type: 'string', description: 'Where the ad sends people. Required for a new ad.' },
            imageUrl: { type: 'string' },
            videoUrl: { type: 'string' },
            thumbnailUrl: { type: 'string', description: 'Required with videoUrl.' },
            callToAction: { type: 'string', description: 'LEARN_MORE (default), SHOP_NOW, SIGN_UP, BOOK_TRAVEL, CONTACT_US, GET_OFFER, ORDER_NOW…' },
          },
        },
        pageAccountId: { type: 'string', description: 'Which Facebook Page runs the ad (social account id from list_social_accounts). Defaults to the first.' },
        pixelId: { type: 'string', description: 'Sales only.' },
        conversionEvent: { type: 'string', description: 'Sales only, e.g. PURCHASE, LEAD, COMPLETE_REGISTRATION.' },
        specialAdCategories: {
          type: 'array',
          items: { type: 'string' },
          description: 'Required by Meta for housing, employment, credit or politics ads: HOUSING, EMPLOYMENT, CREDIT, ISSUES_ELECTIONS_POLITICS.',
        },
        launch: { type: 'boolean', description: 'Start it now, within the spend limits. Default false (built paused).' },
      },
      required: ['adAccountId', 'name', 'objective', 'targeting', 'creative'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_ad_locations',
    description: 'Find location ids (cities, regions) by name on Google Ads, TikTok or LinkedIn, for create_platform_ad_campaign targeting.locationIds. Countries can be given as ISO codes instead.',
    scope: 'ads:read',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: ['google', 'tiktok', 'linkedin'] },
        adAccountId: { type: 'string' },
        query: { type: 'string' },
      },
      required: ['platform', 'adAccountId', 'query'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_platform_ad_campaign',
    description:
      "Build a campaign on Google Ads, TikTok, LinkedIn, Pinterest or Snapchat (for Meta use create_ad_campaign). Always built PAUSED; launch: true also starts it, which spends real money — confirm budget, audience and creative with the user first. Refused launches leave it paused with launchRefused. Budgets are per day in the ad account's currency. What each platform needs: google — a Search campaign: creative.link, 3–15 creative.headlines (≤30 chars), 2–4 creative.descriptions (≤90 chars), targeting.keywords; tiktok — creative.videoUrl, creative.message, creative.link; linkedin — creative.existingPostId, the URN of a company-page post (urn:li:share:… / urn:li:ugcPost:…); pinterest — creative.existingPostId, a pin id this account published; snapchat — creative.videoUrl or imageUrl (9:16, ≤32 MB) and creative.link. All need targeting.countries (ISO codes) or targeting.locationIds.",
    scope: 'ads:write',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: ['google', 'tiktok', 'linkedin', 'pinterest', 'snapchat'] },
        accountId: { type: 'string', description: 'From list_ad_accounts for that platform.' },
        name: { type: 'string' },
        objective: { type: 'string', enum: ['traffic', 'awareness'], description: 'Google supports traffic only.' },
        dailyBudget: { type: 'number' },
        startTime: { type: 'string', description: 'ISO 8601. Default now.' },
        endTime: { type: 'string', description: 'ISO 8601. Default: runs until paused.' },
        targeting: {
          type: 'object',
          properties: {
            countries: { type: 'array', items: { type: 'string' } },
            locationIds: { type: 'array', items: { type: 'string' } },
            ageMin: { type: 'number' },
            ageMax: { type: 'number' },
            gender: { type: 'string', enum: ['all', 'male', 'female'] },
            keywords: { type: 'array', items: { type: 'string' } },
          },
          additionalProperties: false,
        },
        creative: {
          type: 'object',
          properties: {
            link: { type: 'string' },
            headlines: { type: 'array', items: { type: 'string' } },
            descriptions: { type: 'array', items: { type: 'string' } },
            message: { type: 'string' },
            videoUrl: { type: 'string' },
            imageUrl: { type: 'string' },
            callToAction: { type: 'string' },
            existingPostId: { type: 'string' },
            displayName: { type: 'string' },
          },
          additionalProperties: false,
        },
        launch: { type: 'boolean', description: 'Start it now, within the spend limits. Default false.' },
      },
      required: ['platform', 'accountId', 'name', 'objective', 'dailyBudget', 'targeting', 'creative'],
      additionalProperties: false,
    },
  },
  {
    name: 'launch_ad_campaign',
    description:
      "Start (or resume) a paused campaign on any platform. Spends real money: confirm with the user. Refused if it would break the workspace's spend limits.",
    scope: 'ads:write',
    inputSchema: {
      type: 'object',
      properties: {
        campaignId: { type: 'string' },
        adAccountId: { type: 'string', description: 'Required for platforms other than meta.' },
        platform: {
          type: 'string',
          enum: ['meta', 'google', 'tiktok', 'linkedin', 'pinterest', 'snapchat'],
          description: 'Ad platform. Default meta. See list_ad_platforms for which are connected.',
        },
      },
      required: ['campaignId'],
      additionalProperties: false,
    },
  },
  {
    name: 'pause_ad_campaign',
    description: 'Stop a campaign spending, on any platform. Always allowed.',
    scope: 'ads:write',
    inputSchema: {
      type: 'object',
      properties: {
        campaignId: { type: 'string' },
        adAccountId: { type: 'string', description: 'Required for platforms other than meta.' },
        platform: {
          type: 'string',
          enum: ['meta', 'google', 'tiktok', 'linkedin', 'pinterest', 'snapchat'],
          description: 'Ad platform. Default meta. See list_ad_platforms for which are connected.',
        },
      },
      required: ['campaignId'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_ad_budget',
    description:
      "Change a campaign's daily budget (Meta also lifetime). Lowering is always allowed; raising a running campaign is checked against the spend limits. Confirm increases with the user.",
    scope: 'ads:write',
    inputSchema: {
      type: 'object',
      properties: {
        campaignId: { type: 'string' },
        dailyBudget: { type: 'number' },
        lifetimeBudget: { type: 'number', description: 'Meta only.' },
        adAccountId: { type: 'string', description: 'Required for platforms other than meta.' },
        platform: {
          type: 'string',
          enum: ['meta', 'google', 'tiktok', 'linkedin', 'pinterest', 'snapchat'],
          description: 'Ad platform. Default meta. See list_ad_platforms for which are connected.',
        },
      },
      required: ['campaignId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_ad_insights',
    description:
      'Results for a Meta ad account (act_…), campaign, ad set or ad: spend, impressions, reach, clicks, CTR, CPC, CPM, frequency and actions. Use level to break a campaign or account down by campaign, adset or ad.',
    scope: 'ads:read',
    inputSchema: {
      type: 'object',
      properties: {
        objectId: { type: 'string' },
        datePreset: { type: 'string', description: 'today, yesterday, last_7d (default), last_30d, this_month, last_month, maximum.' },
        level: { type: 'string', enum: ['campaign', 'adset', 'ad'] },
      },
      required: ['objectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'boost_post',
    description:
      "Put a daily budget behind a post already published to Facebook, for a number of days. Starts spending at once, so confirm with the user; refused if it would break the spend limits.",
    scope: 'ads:write',
    inputSchema: {
      type: 'object',
      properties: {
        postId: { type: 'string', description: 'Soocify post id, from list_posts.' },
        adAccountId: { type: 'string' },
        dailyBudget: { type: 'number' },
        days: { type: 'number' },
        countries: { type: 'array', items: { type: 'string' } },
        ageMin: { type: 'number' },
        ageMax: { type: 'number' },
      },
      required: ['postId', 'adAccountId', 'dailyBudget', 'days'],
      additionalProperties: false,
    },
  },
  {
    name: 'shorten_link',
    description: 'Shorten a URL so clicks through it are counted.',
    scope: 'links:write',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        label: { type: 'string', description: 'What this link is, for your own reports.' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'generate_caption',
    description:
      "Write post text with Soocify's AI, in the organization's brand voice (its AI profile, template and, if given, the category's direction). Spends 1 AI credit per variant. Returns a generation: if its status is not yet succeeded, call get_generation with its id until it is. The text is in outputs.",
    scope: 'ai:write',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What the post is about.' },
        platform: {
          type: 'string',
          description: "instagram, facebook, tiktok, twitter, linkedin, youtube, or 'all' for one version per platform.",
        },
        variants: { type: 'number', description: '1 to 4. Each is charged. Defaults to 1.' },
        language: { type: 'string', description: 'Language code, e.g. ne or en. Overrides the brand profile.' },
        categoryId: { type: 'string', description: 'Borrow this category\'s direction and hashtags. From list_categories.' },
        templateId: { type: 'string', description: 'Post template. Omit for the organization default.' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'generate_image',
    description:
      'Generate an image for a post, in the brand\'s style. Spends 5 AI credits per variant. Takes up to about a minute: returns a generation, and if its status is not yet succeeded, call get_generation until it is. The finished image URLs in outputs can go straight into create_post or schedule_post as mediaUrls.',
    scope: 'ai:write',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What the image should show.' },
        size: { type: 'string', description: 'e.g. 1024x1024, 1024x1536, 1536x1024.' },
        variants: { type: 'number', description: '1 to 4. Each is charged. Defaults to 1.' },
        categoryId: { type: 'string' },
        templateId: { type: 'string' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'generate_video',
    description:
      'Generate a short video clip from a prompt, or animate an existing image. Spends 50 AI credits per clip, so confirm with the user first. Takes minutes: returns a generation at once; call get_generation now and then until its status is succeeded or failed. The video URL in outputs can be used as mediaUrls in a post.',
    scope: 'ai:write',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What happens in the clip.' },
        sourceImageUrl: { type: 'string', description: 'Animate this image instead of inventing a scene.' },
        durationSeconds: { type: 'number', description: '1 to 15. Defaults to 4.' },
        aspect: { type: 'string', description: "Frame, e.g. '9:16' (default), '16:9', '1:1'." },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'enhance_image',
    description:
      'Improve an existing image: upscale, denoise, remove the background, relight, or outpaint it to another aspect. Spends 3 AI credits. Returns a generation; poll get_generation for the result.',
    scope: 'ai:write',
    inputSchema: {
      type: 'object',
      properties: {
        sourceImageUrl: { type: 'string' },
        enhancement: {
          type: 'string',
          enum: ['upscale', 'denoise', 'remove_background', 'relight', 'outpaint'],
        },
        scale: { type: 'number', enum: [2, 4], description: 'Upscale only.' },
        aspect: { type: 'string', description: "Outpaint only, e.g. '9:16'." },
        prompt: { type: 'string', description: 'Direction for relight or outpaint.' },
      },
      required: ['sourceImageUrl', 'enhancement'],
      additionalProperties: false,
    },
  },
  {
    name: 'upload_media',
    description:
      "Save an image, video, PDF or slide deck (.pptx) into the organization's Soocify media library (its cloud storage), so it can be attached to posts. Use it for anything you made yourself — an image, a chart, slides — or a public file the user points to. Send url (a public https link), urls (several links, up to 30, in order — use this for carousels and slide sets), or base64Data with mimeType. Inline base64 is limited to about 7 MB; use a URL for larger files. Counts against the plan's storage allowance, and is refused when the allowance is used up. Returns the stored URL to pass as mediaUrls to create_post or schedule_post.",
    scope: 'media:write',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public https URL of the file.' },
        urls: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Several public https URLs at once (up to 30), e.g. every slide of a carousel. Saved in this order; each gets its own result.',
        },
        base64Data: {
          type: 'string',
          description: 'The file itself, base64-encoded. A data: URL is accepted too.',
        },
        mimeType: {
          type: 'string',
          description: 'e.g. image/png, video/mp4, application/pdf. Required with base64Data unless it is a data: URL.',
        },
        fileName: { type: 'string', description: 'Original file name, for your reference.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_generation',
    description:
      'Check an AI generation started by generate_caption, generate_image, generate_video or enhance_image. status is queued, running, succeeded or failed; outputs holds the text or media URLs once it has succeeded.',
    scope: 'ai:read',
    inputSchema: {
      type: 'object',
      properties: { generationId: { type: 'string' } },
      required: ['generationId'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_list_servers',
    description: 'Discord servers connected to this workspace, with each one\'s default posting channel and whether server management (channels, roles, rules, AutoMod, moderation) is allowed. Use the id as accountId in the other discord_ tools. Scheduled posts to Discord go through schedule_post like any other account.',
    scope: 'social_accounts:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'discord_list_channels',
    description: 'Text and announcement channels in a connected Discord server. Announcement posts are published to following servers automatically.',
    scope: 'posts:read',
    inputSchema: { type: 'object', properties: { accountId: { type: 'string', description: 'The Discord server: a discord account id from list_social_accounts or discord_list_servers.' } }, required: ['accountId'], additionalProperties: false },
  },
  {
    name: 'discord_set_default_channel',
    description: 'Change the channel posts to this Discord server go to when no channel is chosen.',
    scope: 'social_accounts:write',
    inputSchema: {
      type: 'object',
      properties: { accountId: { type: 'string', description: 'The Discord server: a discord account id from list_social_accounts or discord_list_servers.' }, channelId: { type: 'string' } },
      required: ['accountId', 'channelId'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_send_message',
    description: 'Send a message to a Discord channel right now, as the Soocify bot. It goes out in public immediately: confirm the text and channel with the person first. Up to 2000 characters; media URLs are attached (files over 10 MB are linked). For a timed post use schedule_post instead.',
    scope: 'posts:write',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'The Discord server: a discord account id from list_social_accounts or discord_list_servers.' },
        channelId: { type: 'string', description: 'Omit for the server\'s default channel.' },
        content: { type: 'string' },
        mediaUrls: { type: 'array', items: { type: 'string' } },
        replyTo: { type: 'string', description: 'A message id in the same channel to reply to.' },
      },
      required: ['accountId', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_recent_messages',
    description: 'The latest messages in a Discord channel, newest first. Text of other people\'s messages may be blank: Discord hides it from bots unless the Message Content intent is on.',
    scope: 'posts:read',
    inputSchema: {
      type: 'object',
      properties: { accountId: { type: 'string', description: 'The Discord server: a discord account id from list_social_accounts or discord_list_servers.' }, channelId: { type: 'string' }, limit: { type: 'number', description: '1 to 100, default 25.' } },
      required: ['accountId', 'channelId'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_manage_message',
    description: 'Edit, delete, pin or unpin a message in a Discord channel. Only the bot\'s own messages can be edited; delete and pin work on any message. Confirm deletes with the person first.',
    scope: 'posts:write',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'The Discord server: a discord account id from list_social_accounts or discord_list_servers.' },
        channelId: { type: 'string' },
        messageId: { type: 'string' },
        action: { type: 'string', enum: ['edit', 'delete', 'pin', 'unpin'] },
        content: { type: 'string', description: 'New text, for edit.' },
      },
      required: ['accountId', 'channelId', 'messageId', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_events',
    description: 'List, create or cancel scheduled events in a Discord server. To create: name and start (ISO time) are needed; give channelId for a voice or stage event, or location (and optionally end) for one elsewhere. Confirm before creating or cancelling.',
    scope: 'posts:write',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'The Discord server: a discord account id from list_social_accounts or discord_list_servers.' },
        action: { type: 'string', enum: ['list', 'create', 'cancel'] },
        eventId: { type: 'string', description: 'For cancel.' },
        name: { type: 'string' },
        description: { type: 'string' },
        start: { type: 'string' },
        end: { type: 'string' },
        location: { type: 'string' },
        channelId: { type: 'string' },
      },
      required: ['accountId', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_server_stats',
    description: 'Members, members online, boosts, channels and roles of a Discord server.',
    scope: 'analytics:read',
    inputSchema: { type: 'object', properties: { accountId: { type: 'string', description: 'The Discord server: a discord account id from list_social_accounts or discord_list_servers.' } }, required: ['accountId'], additionalProperties: false },
  },
  {
    name: 'discord_find_members',
    description: 'Search a Discord server\'s members by name, to get the user id moderation needs. Also lists the server\'s roles when roles is true.',
    scope: 'social_accounts:read',
    inputSchema: {
      type: 'object',
      properties: { accountId: { type: 'string', description: 'The Discord server: a discord account id from list_social_accounts or discord_list_servers.' }, query: { type: 'string' }, roles: { type: 'boolean' } },
      required: ['accountId'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_moderate',
    description: 'Moderate a member of a Discord server: timeout, remove_timeout, kick, ban, unban, add_role or remove_role. Works only on servers connected with server management allowed. Always confirm the member, the action and the reason with the person before calling.',
    scope: 'social_accounts:write',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'The Discord server: a discord account id from list_social_accounts or discord_list_servers.' },
        action: { type: 'string', enum: ['timeout', 'remove_timeout', 'kick', 'ban', 'unban', 'add_role', 'remove_role'] },
        userId: { type: 'string', description: 'From discord_find_members.' },
        minutes: { type: 'number', description: 'Timeout length, default 10, at most 40320 (28 days).' },
        roleId: { type: 'string' },
        reason: { type: 'string', description: 'Shown in the server\'s audit log.' },
        deleteMessageHours: { type: 'number', description: 'For ban: also delete their messages from the last N hours (0 to 168).' },
      },
      required: ['accountId', 'action', 'userId'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_server_structure',
    description: 'Every category and channel in a Discord server, in order, with topics, slowmode and which are private. Read this before changing the layout.',
    scope: 'social_accounts:read',
    inputSchema: { type: 'object', properties: { accountId: { type: 'string', description: 'The Discord server: an id from discord_list_servers.' } }, required: ['accountId'], additionalProperties: false },
  },
  {
    name: 'discord_manage_channel',
    description: 'Create, edit or delete a channel or category in a Discord server. Needs the server connected with server management allowed. Show the person the plan (names, categories, who can see or post) and get a yes before creating several; always confirm before delete, which cannot be undone and loses the messages.',
    scope: 'social_accounts:write',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'The Discord server: an id from discord_list_servers.' },
        action: { type: 'string', enum: ['create', 'update', 'delete'] },
        channelId: { type: 'string', description: 'For update and delete.' },
        name: { type: 'string', description: 'Discord lower-cases text channel names and uses dashes, e.g. "product-updates". Emoji are allowed.' },
        type: { type: 'string', enum: ['text', 'voice', 'category', 'announcement', 'stage', 'forum'], description: 'For create; default text. announcement and stage need Community turned on in the server.' },
        categoryId: { type: 'string', description: 'Put the channel in this category (create the category first).' },
        topic: { type: 'string' },
        slowmodeSeconds: { type: 'number', description: '0 to 21600.' },
        nsfw: { type: 'boolean' },
        position: { type: 'number' },
        privateToRoleIds: { type: 'array', items: { type: 'string' }, description: 'Hide it from everyone except these roles (and admins).' },
        readOnly: { type: 'boolean', description: 'Everyone can read, but only postingRoleIds (and admins) can post. Good for announcements and rules.' },
        postingRoleIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['accountId', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_channel_access',
    description: 'Allow or deny permissions for one role (or @everyone when roleId is omitted) in one channel or category, or reset them to the server default. Needs server management.',
    scope: 'social_accounts:write',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'The Discord server: an id from discord_list_servers.' },
        channelId: { type: 'string' },
        roleId: { type: 'string', description: 'Omit for @everyone.' },
        allow: { type: 'array', items: { type: 'string' }, description: 'Permission names: view_channel, send_messages, send_messages_in_threads, create_public_threads, embed_links, attach_files, add_reactions, mention_everyone, read_message_history, manage_messages, pin_messages, manage_channels, manage_roles, manage_threads, kick_members, ban_members, moderate_members, connect, speak, stream, use_application_commands, create_events, manage_events, change_nickname, create_instant_invite.' },
        deny: { type: 'array', items: { type: 'string' }, description: 'Permission names: view_channel, send_messages, send_messages_in_threads, create_public_threads, embed_links, attach_files, add_reactions, mention_everyone, read_message_history, manage_messages, pin_messages, manage_channels, manage_roles, manage_threads, kick_members, ban_members, moderate_members, connect, speak, stream, use_application_commands, create_events, manage_events, change_nickname, create_instant_invite.' },
        reset: { type: 'boolean', description: 'Remove this role\'s override from the channel.' },
      },
      required: ['accountId', 'channelId'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_manage_role',
    description: 'Create, edit or delete a role in a Discord server, with a colour and permissions. The bot can only manage roles below its own role in Server Settings → Roles. Confirm before delete. Use discord_moderate add_role to give a role to a member. Needs server management.',
    scope: 'social_accounts:write',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'The Discord server: an id from discord_list_servers.' },
        action: { type: 'string', enum: ['create', 'update', 'delete'] },
        roleId: { type: 'string', description: 'For update and delete. From discord_find_members with roles: true.' },
        name: { type: 'string' },
        colour: { type: 'string', description: 'Hex, e.g. #5865F2.' },
        showSeparately: { type: 'boolean', description: 'Show members with this role in their own group in the member list.' },
        mentionable: { type: 'boolean' },
        permissions: { type: 'array', items: { type: 'string' }, description: 'Permission names: view_channel, send_messages, send_messages_in_threads, create_public_threads, embed_links, attach_files, add_reactions, mention_everyone, read_message_history, manage_messages, pin_messages, manage_channels, manage_roles, manage_threads, kick_members, ban_members, moderate_members, connect, speak, stream, use_application_commands, create_events, manage_events, change_nickname, create_instant_invite.' },
      },
      required: ['accountId', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_post_rules',
    description: 'Write the server rules: makes a read-only #rules channel if there is none (or uses channelId), posts the numbered rules as one pinned message, and replaces that message when run again. Show the person the rules and get a yes first. Needs server management.',
    scope: 'social_accounts:write',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'The Discord server: an id from discord_list_servers.' },
        rules: { type: 'array', items: { type: 'string' }, description: 'One rule per item, without numbers. All together under 2000 characters.' },
        title: { type: 'string', description: 'Default "Server rules".' },
        channelId: { type: 'string' },
      },
      required: ['accountId', 'rules'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_automod',
    description: "List, create or delete Discord AutoMod rules, which block messages instantly inside Discord. Presets: block_words (keywords, *word* matches inside words), block_links, block_spam, block_profanity (Discord's word lists), block_mention_spam (mentionLimit per message). Optional alertChannelId logs each block there; timeoutMinutes times out the sender (block_words and block_links only). Confirm before creating or deleting. Needs server management.",
    scope: 'social_accounts:write',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'The Discord server: an id from discord_list_servers.' },
        action: { type: 'string', enum: ['list', 'create', 'delete'] },
        ruleId: { type: 'string', description: 'For delete.' },
        preset: { type: 'string', enum: ['block_words', 'block_links', 'block_spam', 'block_profanity', 'block_mention_spam'] },
        name: { type: 'string' },
        keywords: { type: 'array', items: { type: 'string' } },
        allow: { type: 'array', items: { type: 'string' }, description: 'Words or links that are fine despite the rule.' },
        mentionLimit: { type: 'number' },
        alertChannelId: { type: 'string' },
        timeoutMinutes: { type: 'number' },
      },
      required: ['accountId', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_update_server',
    description: 'Change a Discord server\'s name, description, icon (an image URL), verification level, or the channel where Discord posts join messages. Confirm the change first. Needs server management.',
    scope: 'social_accounts:write',
    inputSchema: {
      type: 'object',
      properties: {
        accountId: { type: 'string', description: 'The Discord server: an id from discord_list_servers.' },
        name: { type: 'string' },
        description: { type: 'string', description: 'Shown only on Community servers.' },
        iconUrl: { type: 'string' },
        verificationLevel: { type: 'string', enum: ['none', 'low', 'medium', 'high', 'highest'] },
        welcomeChannelId: { type: 'string' },
      },
      required: ['accountId'],
      additionalProperties: false,
    },
  },
  {
    name: 'discord_create_invite',
    description: 'Make an invite link to a Discord server. maxAgeHours 0 never expires (default 168, a week); maxUses 0 is unlimited.',
    scope: 'posts:write',
    inputSchema: {
      type: 'object',
      properties: { accountId: { type: 'string', description: 'The Discord server: an id from discord_list_servers.' }, channelId: { type: 'string' }, maxAgeHours: { type: 'number' }, maxUses: { type: 'number' } },
      required: ['accountId'],
      additionalProperties: false,
    },
  },
];
