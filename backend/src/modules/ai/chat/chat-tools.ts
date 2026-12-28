/**
 * What the assistant is allowed to do, and which of those need a person.
 *
 * The split is the whole safety model. Reading is harmless and happens
 * inline — asking which accounts are connected should not require a click.
 * Anything that creates, spends or schedules is only ever *proposed*: the call
 * is written down with its exact arguments and executed when somebody confirms
 * that row, never on the model's say-so.
 *
 * Generating counts as mutating because it spends credits. A chat that can
 * quietly bill an organization is a chat nobody should trust.
 */
export const READ_TOOLS = [
  'list_social_accounts',
  'list_categories',
  'list_recent_posts',
  'list_post_templates',
  'read_brand_profile',
] as const;
export const MUTATING_TOOLS = ['create_category', 'generate_content', 'schedule_post'] as const;

export type ReadTool = (typeof READ_TOOLS)[number];
export type MutatingTool = (typeof MUTATING_TOOLS)[number];

export const isMutating = (name: string): name is MutatingTool =>
  (MUTATING_TOOLS as readonly string[]).includes(name);

export const CHAT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_social_accounts',
      description:
        'The social accounts connected to this organization, with their id, platform and name. Each carries withinPlan: only those are usable — the rest exceed the plan and will be refused. Call this before scheduling: scheduling needs account ids, not platform names.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_categories',
      description: 'The content categories (queues) this organization has, with ids and names.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_recent_posts',
      description:
        "This organization's ten most recent posts, with their text and status. Use it when the user refers to previous posts or asks for something in the style of what they have posted before.",
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_post_templates',
      description:
        "This organization's post templates: the visual recipes that make its posts look alike. Each has an id, a name and the style it produces. Pass the id to generate_content as templateId so a generated image carries the brand rather than looking like stock.",
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_brand_profile',
      description:
        "The organization's brand parameters: voice, audience, industry, languages, banned words and call to action.",
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_category',
      description: 'Propose creating a content category. Requires the user to confirm.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Short name, e.g. "Venue spotlights".' },
          description: { type: 'string', description: 'What kind of post belongs in it.' },
          color: { type: 'string', description: 'Hex colour such as #1976d2.' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_content',
      description:
        'Propose generating a caption or an image. Spends credits, so it requires the user to confirm.',
      parameters: {
        type: 'object',
        properties: {
          modality: { type: 'string', enum: ['text', 'image'] },
          prompt: { type: 'string', description: 'What the content should be about.' },
          platform: {
            type: 'string',
            description: "A platform key such as instagram, or 'all' for one version each.",
          },
          variants: { type: 'integer', minimum: 1, maximum: 4 },
          templateId: {
            type: 'string',
            description:
              'A template id from list_post_templates. For images, always pass one if the organization has any — it is what makes the picture look like this brand. Omit only when the user asks for something deliberately off-template.',
          },
        },
        required: ['modality', 'prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'schedule_post',
      description:
        'Propose scheduling a post. Requires the user to confirm. Call list_social_accounts first to get real account ids.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          content: { type: 'string', description: 'The post text itself.' },
          scheduledFor: {
            type: 'string',
            description: 'ISO 8601 date and time, e.g. 2026-09-23T10:00:00+05:45.',
          },
          socialAccountIds: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Account ids from list_social_accounts where withinPlan is true. Never platform names, and never an account the plan does not cover.',
          },
          categoryId: { type: 'string', description: 'Optional category to file it under.' },
          attachGenerationId: {
            type: 'string',
            description:
              'The generationId returned by an approved generate_content action. The image is looked up and attached when the post is scheduled — never write an image URL yourself, you do not have one.',
          },
        },
        required: ['content', 'scheduledFor', 'socialAccountIds'],
      },
    },
  },
];

/**
 * What the person is asked to agree to, in their words rather than JSON.
 *
 * `coveredAccountIds` is the subset the plan allows. The summary counts those
 * rather than everything the model asked for: approving "to 4 accounts" and
 * having it go to 2 is a confirmation that misdescribes what it confirms, and
 * the two left out are worth naming at the moment the decision is made rather
 * than in the result afterwards.
 */
export function summarise(
  tool: string,
  args: Record<string, any>,
  coveredAccountIds?: Set<string>,
): string {
  switch (tool) {
    case 'create_category':
      return `Create a category called "${args.name}"${args.description ? ` — ${args.description}` : ''}.`;
    case 'generate_content':
      return `Generate ${args.variants && args.variants > 1 ? `${args.variants} ` : ''}${
        args.modality === 'image' ? 'image' : 'caption'
      }${args.platform ? ` for ${args.platform}` : ''}: "${String(args.prompt).slice(0, 120)}". This spends credits.`;
    case 'schedule_post': {
      const media = args.attachGenerationId ? 1 : 0;
      const requested: string[] = args.socialAccountIds || [];
      const covered = coveredAccountIds
        ? requested.filter((id) => coveredAccountIds.has(id))
        : requested;
      const skipped = requested.length - covered.length;
      return (
        `Schedule a post for ${args.scheduledFor} to ${covered.length} account(s)` +
        (skipped > 0 ? ` (${skipped} not covered by your plan, left out)` : '') +
        `${media ? ` with ${media} image(s)` : ''}: "${String(args.content || '').slice(0, 120)}".`
      );
    }
    default:
      return `Run ${tool}.`;
  }
}
