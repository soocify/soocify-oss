/**
 * The guided tour: the platform walking you through itself, in order.
 *
 * A guide answers "how does this work" for someone who already knows what they
 * are looking at. The tour is for the first hour, when they do not — so it
 * drives, taking the reader to each page as they advance rather than telling
 * them where to click and hoping.
 *
 * Steps are ordered and every step names its page. Nothing here describes a
 * feature that does not exist.
 */

export interface TourStep {
  id: string;
  title: string;
  /** Where the reader is taken when they reach this step. */
  href: string;
  /** Why this page exists, in two or three sentences. */
  details: string;
  /** What to actually do here, in order. */
  todo?: string[];
  /** The guide that covers this in full. */
  guide?: string;
  /** Something that catches people out at this step. */
  note?: string;
  /**
   * An action the tour can perform on the reader's behalf. It opens the page's
   * own form, prefilled where that helps — it never saves anything. The reader
   * still presses the button that commits.
   */
  action?: { label: string; param: string };
}

export const PLATFORM_TOUR: TourStep[] = [
  {
    id: 'welcome',
    title: 'Welcome to Soocify',
    href: '/dashboard',
    details:
      'This tour walks the whole product in ten steps, taking you to each page as you go. It takes about five minutes, you can leave at any point, and nothing here changes your account — reading is safe.',
    todo: [
      'Use Next and Back to move through the tour.',
      'Each step opens the page it describes, so you can try it as you read.',
      'Close the panel whenever you want; reopen it from the question mark in the top bar.',
    ],
    guide: 'getting-started',
  },
  {
    id: 'connect',
    title: 'First, connect an account',
    href: '/social-accounts',
    details:
      'Everything else depends on this page. Until one social account is connected, posts can be written and scheduled but nothing can go out. Each platform signs you in on its own page and hands back permission to post on your behalf.',
    todo: [
      'Choose Connect and pick a platform.',
      'Approve every permission it asks for — declining one usually disables a whole feature.',
      'Instagram needs a Business or Creator account; a personal one will connect and then publish nothing.',
    ],
    guide: 'connecting-accounts',
    note: 'Tokens expire. When an account shows as failing, reconnect it here — scheduled posts for it are held, not lost.',
    action: { label: 'Show me the platforms', param: 'connect' },
  },
  {
    id: 'write',
    title: 'Write your first post',
    href: '/posts',
    details:
      'One post can go to several platforms at once, and each platform can carry its own version of the text. That matters more than it sounds: a sentence that works on LinkedIn rarely works on X, and rewriting per platform is the difference between broadcasting and speaking.',
    todo: [
      'Write the post and pick which connected accounts it goes to.',
      'Adjust the text per platform where it needs it.',
      'Publish now, schedule it, or leave it as a draft.',
    ],
    guide: 'creating-posts',
    action: { label: 'Open the composer', param: 'new-post' },
  },
  {
    id: 'calendar',
    title: 'See it on the calendar',
    href: '/calendar',
    details:
      'The calendar is the whole schedule in one view — what is going out, when, and to where. A schedule keeps the timezone it was created in, so 09:00 stays 09:00 for your audience no matter where you happen to be that week.',
    todo: [
      'Find the post you just scheduled.',
      'Drag it to a different day, or open it to edit.',
      'Check the gaps — empty stretches are what categories exist to fill.',
    ],
    guide: 'scheduling',
  },
  {
    id: 'categories',
    title: 'Stop picking dates by hand',
    href: '/categories',
    details:
      'A category is a bucket of posts with its own posting times: "Quotes" every weekday at 13:00, say. You set the times once and then only add posts — each slot takes the next one in line. Turn on recycling and published posts return to the back of the queue, so a library of twelve fills twelve weeks and then starts again.',
    todo: [
      'Create a category and give it the times it should publish.',
      'Add a few posts to it.',
      'Turn recycling on for evergreen content, and off for anything tied to a date.',
    ],
    guide: 'categories-queue',
    note: 'A recycled post republishes exactly as written. Anything containing "this week" or a price belongs in a publish-once category.',
    action: { label: 'Create a starter category', param: 'new-category' },
  },
  {
    id: 'sources',
    title: 'Keep the queue full',
    href: '/sources',
    details:
      'A queue only works while it has something in it. Point Soocify at your blog, podcast or YouTube channel and every new item becomes a post — a draft to look over, or straight into a category if you trust the source. Hashtag sets live here too, so a team tags consistently.',
    todo: [
      'Add the feed for something you already publish.',
      'Send your own content straight to a category; send anything you curate to drafts first.',
      'Save the hashtags you retype most as a set.',
    ],
    guide: 'sources',
    action: { label: 'Add a feed', param: 'new-feed' },
  },
  {
    id: 'inbox',
    title: 'Answer what comes back',
    href: '/inbox',
    details:
      'Comments, direct messages and reviews from every connected account arrive in one list, and replies go back out to the platform they came from. Publishing is only half of social; this is the other half, and it is the half that decides whether anyone returns.',
    todo: [
      'Use Sync now if you are waiting on something.',
      'Reply to a thread, and assign one to a colleague.',
      'Close threads once dealt with, so a shared inbox does not become everybody assuming somebody else answered.',
    ],
    guide: 'inbox',
    note: 'Messaging platforms close free-form replies 24 hours after the person last wrote. Answer inside the window or wait for them to write again.',
  },
  {
    id: 'team',
    title: 'Bring in the rest of the team',
    href: '/users',
    details:
      'Invite an editor, a client, or nobody at all. Every organization gets its own copy of the standard roles, so editing Manager changes your Manager and nobody else’s — and a page hidden from a role is closed to it, not merely hidden from the menu.',
    todo: [
      'Invite someone with the role they should have.',
      'Open Roles to see exactly what that role can do and see.',
      'Turn on approvals under Settings if posts should be signed off before going out.',
    ],
    guide: 'team-roles',
    note: 'Approval applies only to people who cannot publish. In an account where everyone is an administrator, turning it on appears to do nothing — because there is nobody it applies to yet.',
    action: { label: 'Open the invite form', param: 'invite' },
  },
  {
    id: 'measure',
    title: 'See what worked',
    href: '/analytics',
    details:
      'Post metrics answer "did this land". Account metrics — followers, growth — answer "is this working over months". Numbers keep moving for a day or two after a post goes out, because the platform is still counting; that is not an error here.',
    todo: [
      'Compare a platform against its own past rather than against another platform.',
      'Look at Competitors for what earns reaction in your field.',
      'Use short links when you care about clicks rather than likes.',
    ],
    guide: 'analytics',
  },
  {
    id: 'finish',
    title: 'That is the tour',
    href: '/help',
    details:
      'Every part of this has a full guide behind it, with steps and a worked example. The question mark in the top bar opens the guide for whatever page you are on, and the icon beside a page title does the same without losing your place.',
    todo: [
      'Browse the guides whenever something is unclear.',
      'Start the tour again from here if you want a second pass.',
    ],
    guide: 'getting-started',
  },
];
