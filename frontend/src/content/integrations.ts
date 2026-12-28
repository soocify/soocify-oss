/**
 * The tools that can drive Soocify from outside it.
 *
 * Every entry here is a client of one thing: the Soocify MCP server. Claude,
 * ChatGPT, Perplexity and Cursor all speak MCP, so "integrating" each of them is
 * a matter of telling someone where the server is and how to authenticate —
 * there is no per-vendor code behind these cards. Zapier and n8n are the same
 * idea over the REST API.
 */

export interface IntegrationStep {
  title: string;
  body?: string;
  /** Shown in a copyable code block. */
  command?: string;
  /** An external link the step refers to. */
  link?: { label: string; href: string };
}

export interface IntegrationTab {
  label: string;
  steps: IntegrationStep[];
}

export interface Integration {
  id: string;
  name: string;
  /** One line, as it appears on the card. */
  tagline: string;
  /** Two or three sentences on the detail page. */
  description: string;
  /** Emoji stand-in for the vendor mark; we have no licence to their logos. */
  glyph: string;
  category: 'AI assistants' | 'Editors & agents' | 'Automation' | 'Protocol';
  tabs: IntegrationTab[];
  /** Prompts that actually exercise the tools this server exposes. */
  examplePrompts?: string[];
}

/** Filled in at render time from the running API's own address. */
export const MCP_URL_PLACEHOLDER = '{{MCP_URL}}';

const CONNECT_WITH_KEY: IntegrationStep = {
  title: 'Create an API key',
  body:
    'Developer → API keys. Give it only the scopes you want an assistant to have — read-only is a reasonable place to start.',
};

export const INTEGRATIONS: Integration[] = [
  {
    id: 'claude',
    name: 'Claude',
    tagline: 'Manage your content from Claude and Claude Code',
    description:
      'Ask Claude what is scheduled, have it draft posts, and queue them into a category — in plain language, without leaving the conversation. Posts it writes are saved as drafts for you to review.',
    glyph: '✳️',
    category: 'AI assistants',
    tabs: [
      {
        label: 'Claude Code',
        steps: [
          CONNECT_WITH_KEY,
          {
            title: 'Add the Soocify MCP server',
            body: 'Run this in your terminal, with the key you just created.',
            command: `claude mcp add --transport http soocify ${MCP_URL_PLACEHOLDER} --header "Authorization: Bearer sk_your_key"`,
          },
          {
            title: 'Check it connected',
            body: 'Start a session and run /mcp. Soocify should be listed, with its tools.',
            command: '/mcp',
          },
        ],
      },
      {
        // Claude's custom-connector dialog takes a URL and OAuth details — there
        // is nowhere to paste a static API key. Until Soocify's MCP server
        // speaks OAuth, Desktop connects through the local bridge below, which
        // holds the key on the user's own machine.
        label: 'Claude Desktop',
        steps: [
          CONNECT_WITH_KEY,
          {
            title: 'Add Soocify to your Claude Desktop config',
            body:
              'Settings → Developer → Edit config, then add the entry below and restart Claude Desktop. The bridge runs locally and keeps your key on your machine.',
            command: `{
  "mcpServers": {
    "soocify": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote", "${MCP_URL_PLACEHOLDER}",
        "--header", "Authorization: Bearer sk_your_key"
      ]
    }
  }
}`,
          },
          {
            title: 'Check it appears',
            body:
              'Open a new conversation — Soocify should be listed under the tools menu in the composer.',
          },
        ],
      },
    ],
    examplePrompts: [
      'Show me everything scheduled in Soocify this week',
      'Draft a Soocify post announcing our new pricing, and queue it in the Blog posts category',
      'Which of my connected accounts have nothing scheduled for tomorrow?',
      'What did my Meta campaigns spend last week, and what did they get for it?',
    ],
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    tagline: 'Manage your content from ChatGPT and Codex',
    description:
      'Connect Soocify as an MCP server in ChatGPT, and ask it to review what is queued or draft new posts. The same server, the same tools.',
    glyph: '🤖',
    category: 'AI assistants',
    tabs: [
      {
        label: 'ChatGPT',
        steps: [
          CONNECT_WITH_KEY,
          {
            title: 'Add Soocify as a connector',
            body:
              'Settings → Connectors → Add. Choose an MCP server, paste the URL, and authenticate with your API key as a Bearer token.',
            command: MCP_URL_PLACEHOLDER,
          },
          {
            title: 'Turn it on for a chat',
            body: 'Pick Soocify from the connectors list before you ask.',
          },
        ],
      },
      {
        // Codex reads its MCP servers from config.toml. The bridge is used here
        // for the same reason as Claude Desktop: it is the form that works
        // across versions, and it keeps the key in a file on the user's own
        // machine rather than in a hosted connector.
        label: 'Codex CLI',
        steps: [
          CONNECT_WITH_KEY,
          {
            title: 'Add Soocify to ~/.codex/config.toml',
            body:
              'Create the file if it does not exist, then add the block below with your key.',
            command: `[mcp_servers.soocify]
command = "npx"
args = [
  "-y", "mcp-remote", "${MCP_URL_PLACEHOLDER}",
  "--header", "Authorization: Bearer sk_your_key"
]`,
          },
          {
            title: 'Check it loaded',
            body:
              'Start Codex and ask it what tools it has. Soocify’s should be listed — list_social_accounts, list_posts and the rest.',
          },
        ],
      },
    ],
    examplePrompts: [
      'List my Soocify categories and how many posts each has queued',
      'Draft three post variations for our webinar and put them in Soocify as drafts',
      'Summarise how my posts performed last month and plan next week’s calendar slots',
    ],
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    tagline: 'Manage your content from Perplexity Web and Desktop',
    description:
      'Research something in Perplexity and turn it into a draft without copying text between tabs — Soocify appears as a connector it can call.',
    glyph: '🔎',
    category: 'AI assistants',
    tabs: [
      {
        label: 'Perplexity',
        steps: [
          CONNECT_WITH_KEY,
          {
            title: 'Add the connector',
            body:
              'Settings → Connectors → Add connector, then paste the server URL and your key as a Bearer token.',
            command: MCP_URL_PLACEHOLDER,
          },
        ],
      },
    ],
    examplePrompts: [
      'Summarise this article and draft a Soocify post about it for LinkedIn',
    ],
  },
  {
    id: 'grok',
    name: 'Grok',
    tagline: 'Manage your content from Grok',
    description:
      'Connect Soocify to Grok so it can read your schedule and draft posts. Grok reaches the same MCP server as every other assistant here — the tools, and the limits on them, are identical.',
    glyph: '🛰️',
    category: 'AI assistants',
    tabs: [
      {
        label: 'Grok',
        steps: [
          CONNECT_WITH_KEY,
          {
            // Grok's connector UI has moved more than once, so this names what
            // to look for rather than a menu path that may be wrong by the time
            // somebody reads it.
            title: 'Add Soocify as a connector',
            body:
              'In Grok’s settings, find Connectors (called Integrations in some versions) and add a custom MCP server. Paste the URL below and authenticate with your Soocify API key as a Bearer token. Custom connectors need a Grok plan that offers them.',
            command: MCP_URL_PLACEHOLDER,
          },
          {
            title: 'Enable it in a conversation',
            body: 'Switch Soocify on from the tools menu before you ask.',
          },
        ],
      },
    ],
    examplePrompts: [
      'What is scheduled in Soocify for the next three days?',
      'Draft a Soocify post about our new feature and save it as a draft',
    ],
  },
  {
    id: 'cursor',
    name: 'Cursor',
    tagline: 'Build and automate from your editor',
    description:
      'Add Soocify to Cursor’s MCP settings and drive it from the editor — useful when the content lives beside the code, like release notes.',
    glyph: '🖱️',
    category: 'Editors & agents',
    tabs: [
      {
        label: 'Cursor',
        steps: [
          CONNECT_WITH_KEY,
          {
            title: 'Add it to mcp.json',
            body:
              'Settings → MCP → Add new server, or edit ~/.cursor/mcp.json directly. Use the project’s .cursor/mcp.json instead if only one repository should have it.',
            command: `{
  "mcpServers": {
    "soocify": {
      "url": "${MCP_URL_PLACEHOLDER}",
      "headers": { "Authorization": "Bearer sk_your_key" }
    }
  }
}`,
          },
          {
            title: 'Check it connected',
            body:
              'Settings → MCP lists the server and its tools. A red dot usually means the URL is unreachable from this machine, or the key is wrong.',
          },
        ],
      },
    ],
    examplePrompts: [
      'Draft a Soocify post from the changelog entry I just wrote',
      'What did we publish last week? Summarise it for the release notes',
    ],
  },
  {
    id: 'mcp',
    name: 'MCP',
    tagline: 'Connect any tool to the Soocify MCP server',
    description:
      'Everything on this page is a client of one server. Any tool that speaks the Model Context Protocol can use it — point it at the URL below and authenticate with a Soocify API key as a Bearer token.',
    glyph: '🔌',
    category: 'Protocol',
    tabs: [
      {
        label: 'Any MCP client',
        steps: [
          CONNECT_WITH_KEY,
          {
            title: 'Server URL',
            body: 'Streamable HTTP transport. Send your key as an Authorization header.',
            command: MCP_URL_PLACEHOLDER,
          },
          {
            title: 'See what it offers',
            body:
              'A GET on the same URL returns the server description and its tool names, without a key.',
            command: `curl ${MCP_URL_PLACEHOLDER}`,
          },
        ],
      },
    ],
  },
  {
    id: 'n8n',
    name: 'n8n',
    tagline: 'Workflow automation with n8n',
    description:
      'Use the MCP Client node to call Soocify tools inside a workflow, or the HTTP node against the public API. Good for "when this happens, draft a post".',
    glyph: '🔁',
    category: 'Automation',
    tabs: [
      {
        label: 'n8n',
        steps: [
          CONNECT_WITH_KEY,
          {
            title: 'Add an MCP Client node',
            body: 'Set the endpoint to the Soocify server and add a Bearer auth header.',
            command: MCP_URL_PLACEHOLDER,
          },
          {
            title: 'Or call the REST API',
            body: 'Every MCP tool has a plain HTTP equivalent under /v1.',
            command: `curl -H "Authorization: Bearer sk_your_key" ${MCP_URL_PLACEHOLDER.replace('/mcp', '/v1/posts')}`,
          },
        ],
      },
    ],
  },
  {
    id: 'zapier',
    name: 'Zapier',
    tagline: 'Automate workflows with Zapier',
    description:
      'Until a Soocify Zapier app exists, use Zapier’s Webhooks action against the public API — the same key, the same endpoints.',
    glyph: '⚡',
    category: 'Automation',
    tabs: [
      {
        label: 'Zapier',
        steps: [
          CONNECT_WITH_KEY,
          {
            title: 'Add a Webhooks by Zapier action',
            body:
              'Choose POST, set the URL below, and add a header: Authorization: Bearer sk_your_key.',
            command: MCP_URL_PLACEHOLDER.replace('/mcp', '/v1/posts'),
          },
        ],
      },
    ],
  },
];

export function findIntegration(id: string): Integration | undefined {
  return INTEGRATIONS.find((entry) => entry.id === id);
}
