/**
 * The in-app guides.
 *
 * Kept as data rather than pages so the same guide can be read in three places
 * without being written three times: the help icon beside a feature, the Help
 * centre, and search. Every guide describes what the product actually does
 * today — a guide for something unbuilt is worse than no guide, because it
 * sends people looking for a button that is not there.
 */

export type HelpCategory =
  | 'Getting started'
  | 'Publishing'
  | 'Automation'
  | 'Engagement'
  | 'Measuring'
  | 'Your team'
  | 'Your account';

export interface HelpStep {
  text: string;
  /** Where this step happens. Rendered as a button that takes the reader there. */
  href?: string;
  /** Label for that button. Defaults to "Take me there". */
  hrefLabel?: string;
}

export interface HelpSection {
  heading: string;
  /** One or two short paragraphs. Say why, not only how. */
  body?: string;
  /** Numbered when order matters. A step can carry the page it happens on. */
  steps?: HelpStep[];
  /**
   * A worked example with real values. Abstract instructions are easy to write
   * and hard to follow; one concrete case settles most questions.
   */
  example?: { title: string; body: string };
  /** Things that surprise people. Shown as a caution. */
  note?: string;
}

export interface HelpGuide {
  /** Stable id. `<HelpButton topic="scheduling" />` refers to this. */
  id: string;
  title: string;
  category: HelpCategory;
  /** One sentence, shown in the list and under the title. */
  summary: string;
  /** The page this guide is about, offered at the top of the guide. */
  href?: string;
  sections: HelpSection[];
  related?: string[];
}

export const HELP_GUIDES: HelpGuide[] = [
  {
    id: 'getting-started',
    title: 'Getting started',
    category: 'Getting started',
    summary: 'The shortest path from an empty account to a post that goes out on its own.',
    href: '/dashboard',
    sections: [
      {
        heading: 'The five minutes that matter',
        steps: [
          { text: 'Connect a social account under Social Accounts. Nothing can publish until at least one is connected.', href: '/social-accounts', hrefLabel: 'Open Social Accounts' },
          { text: 'Write a post under Posts, choose which connected accounts it goes to, and pick a time.', href: '/posts', hrefLabel: 'Open Posts' },
          { text: 'Open Calendar to see it sitting in its slot.', href: '/calendar', hrefLabel: 'Open Calendar' },
          { text: 'Once you have more than a handful of posts, set up Categories so you stop picking dates by hand.', href: '/categories', hrefLabel: 'Open Categories' },
        ],
      },
      {
        heading: 'Two ways to schedule',
        example: {
          title: 'A bakery in its first week',
          body:
            'Their Saturday market post is dated: it has to land on Friday at 17:00. Their "meet the team" and recipe posts are not — those go into a Stories category that publishes Tuesdays and Thursdays at 08:00, and they never think about dates for them again.',
        },
        body:
          'A post can carry its own date and time, which is right for anything tied to a moment — a launch, an event, a reply to something in the news. Or it can belong to a category, and go out in that category’s next free slot. Most accounts end up using both.',
      },
      {
        heading: 'What runs on its own',
        body:
          'The publisher checks every five minutes for anything due. Feeds are polled, the inbox is synced, and analytics are refreshed on their own schedules. You do not have to leave the app open.',
      },
    ],
    related: ['connecting-accounts', 'creating-posts', 'categories-queue'],
  },
  {
    id: 'connecting-accounts',
    title: 'Connecting social accounts',
    category: 'Getting started',
    summary: 'How each platform is connected, and what to do when a connection stops working.',
    href: '/social-accounts',
    sections: [
      {
        heading: 'Connecting',
        body:
          'Most platforms use their own sign-in page: choose the platform, approve the permissions, and you land back here with the account connected. Facebook asks you to pick which Page, and Instagram requires a Business or Creator account.',
        steps: [
          { text: 'Go to Social Accounts and choose Connect.', href: '/social-accounts', hrefLabel: 'Open Social Accounts' },
          { text: 'Pick the platform and sign in on that platform’s own page.' },
          { text: 'Approve every permission it asks for. Declining one usually disables a whole feature rather than a single button.' },
        ],
      },
      {
        heading: 'The two that are different',
        example: {
          title: 'Connecting an Instagram Business account',
          body:
            'Switch the account to Business or Creator in the Instagram app first, then connect here. A personal account will sign in and then publish nothing — Instagram simply does not expose posting for personal accounts.',
        },
        body:
          'Bluesky supports direct sign-in via Quick Connect (and still accepts an app password under Manual setup). WhatsApp Business connects with a phone number ID and a token from your Meta Business account, because a WhatsApp number belongs to a business account rather than to a person.',
      },
      {
        heading: 'When an account stops working',
        body:
          'Tokens expire, and a password change or a revoked app ends them early. A failing account is marked on the Social Accounts page — reconnect it there. Scheduled posts for a disconnected account are held rather than lost.',
        note:
          'Reconnect after a permission change too. An existing token keeps the permissions it was granted with; new ones only arrive with a fresh sign-in.',
      },
    ],
    related: ['creating-posts', 'inbox'],
  },
  {
    id: 'creating-posts',
    title: 'Writing and publishing a post',
    category: 'Publishing',
    summary: 'One piece of content, adapted per platform, published now or later.',
    href: '/posts',
    sections: [
      {
        heading: 'One post, many platforms',
        example: {
          title: 'One announcement, three voices',
          body:
            'LinkedIn gets three sentences and no hashtags. X gets the sharpest line and a link. Instagram gets the photo, a shorter caption, and five tags from your saved set. Same post, three versions, one scheduled time.',
        },
        body:
          'Write once and choose the accounts it goes to. Each platform can carry its own version of the text, which is worth using: what reads well on LinkedIn rarely reads well on X.',
      },
      {
        heading: 'Media',
        body:
          'Images and video are uploaded here and sent on at publish time. Platforms disagree about what they accept — Instagram will not take a post with no image, and video length limits differ — so a post that fails on one platform can still succeed on the others. The result is recorded per platform.',
      },
      {
        heading: 'Publish now, or schedule',
        steps: [
          { text: 'Publish now sends it immediately to every enabled platform.' },
          { text: 'Schedule keeps the date and time you pick, and the publisher takes it from there.' },
          { text: 'Save as draft leaves it in your library with nothing armed.' },
        ],
        note:
          'If your organization requires approval and you cannot publish, scheduling still keeps your date — the post simply waits for approval before its slot arms.',
      },
    ],
    related: ['scheduling', 'approvals', 'links'],
  },
  {
    id: 'scheduling',
    title: 'Scheduling and the calendar',
    category: 'Publishing',
    summary: 'How dated posts are queued, repeated, and what happens when one is missed.',
    href: '/calendar',
    sections: [
      {
        heading: 'How the publisher works',
        body:
          'Every five minutes the publisher looks for posts whose time has come and whose status says they are cleared to go. That is why a post can be scheduled and still not go out: an unapproved post holds a dormant schedule on purpose.',
      },
      {
        heading: 'Timezones',
        example: {
          title: '09:00 means 09:00 where you set it',
          body:
            'You schedule 09:00 Kathmandu time and then travel to London. The post still goes out at 09:00 in Kathmandu — 04:15 your local time — because the schedule kept the zone it was written in.',
        },
        body:
          'A schedule stores the timezone it was created in, so a post set for 09:00 goes out at 09:00 in that zone regardless of where you are when it fires.',
      },
      {
        heading: 'Repeating posts',
        body:
          'A schedule can repeat daily, weekly or monthly, with an end date. For content meant to come round again indefinitely, a recycling category is the better tool — it spreads repeats across your library instead of posting the same thing on a fixed cycle.',
      },
      {
        heading: 'A missed slot',
        body:
          'If a post is still waiting for approval when its time arrives, your organization’s setting decides: it is either dropped, or allowed to go out late once approved. Set this under Settings → Approvals.',
      },
    ],
    related: ['categories-queue', 'approvals'],
  },
  {
    id: 'categories-queue',
    title: 'Categories, the queue and evergreen posts',
    category: 'Automation',
    summary: 'Schedule the category, not the post — and let good content come round again.',
    href: '/categories',
    sections: [
      {
        heading: 'The idea',
        body:
          'A category is a bucket of posts with its own posting times: "Blog posts" every Tuesday at 09:00, "Quotes" every weekday at 13:00. You set the times once, then add posts to the category. Each slot takes the next post in line, so adding ten posts fills the next ten slots — you never pick a date again.',
      },
      {
        heading: 'Setting one up',
        steps: [
          { text: 'Create a category and give it the times it should publish.', href: '/categories', hrefLabel: 'Open Categories' },
          { text: 'Choose the accounts those slots publish to.' },
          { text: 'Add posts to the category. The calendar then shows where they land.' },
        ],
      },
      {
        heading: 'Evergreen recycling',
        example: {
          title: 'Twelve quotes, a year of Tuesdays',
          body:
            'A Quotes category with twelve posts, publishing every Tuesday at 13:00 with recycling on, runs for twelve weeks and then starts again — the first quote reappears in week thirteen. Add a thirteenth post and the gap widens to thirteen weeks.',
        },
        body:
          'Turn recycling on and a published post returns to the back of its category’s queue instead of being finished, so it comes round again weeks later. That is what lets a modest library fill a schedule indefinitely. Turn it off for anything tied to a moment: an announcement should go out once.',
        note:
          'A recycled post is republished as it was written. Anything that will read as stale in three months — "this week", a countdown, a price — belongs in a publish-once category.',
      },
      {
        heading: 'Pausing and reordering',
        body:
          'Pausing a category leaves its slots empty rather than pulling forward whatever is next, which is what you want while a campaign is on hold. Reordering changes what publishes next without touching any dates.',
      },
    ],
    related: ['scheduling', 'sources'],
  },
  {
    id: 'sources',
    title: 'Sources: feeds and hashtag sets',
    category: 'Automation',
    summary: 'Keep the queue full from a blog or channel, and keep hashtags consistent.',
    href: '/sources',
    sections: [
      {
        heading: 'Feeds',
        body:
          'Point Soocify at a blog, podcast or YouTube channel and every new item becomes a post — either a draft for you to look over, or straight into a category queue if you trust the source. This is the usual answer to "the queue keeps running dry".',
      },
      {
        heading: 'Drafts or straight to queue',
        example: {
          title: 'Your blog versus someone else’s',
          body:
            'Your own blog feed goes straight into the Blog posts category: you wrote it, you already approved it. An industry newsletter you curate goes to drafts, because one bad headline published automatically costs more than the minute it takes to glance at it.',
        },
        body:
          'Send your own blog straight to a queue; send anything you curate to drafts first. The difference is whether a bad item can publish without a person seeing it.',
      },
      {
        heading: 'Hashtag sets',
        body:
          'A named set of hashtags you can drop into a post instead of retyping them. Sets keep tags consistent across a team, which matters more than it sounds when several people post for one brand.',
      },
    ],
    related: ['categories-queue', 'creating-posts'],
  },
  {
    id: 'links',
    title: 'Short links and campaign tags',
    category: 'Automation',
    summary: 'Shorten links, count the clicks, and tag campaigns without editing every URL.',
    href: '/links',
    sections: [
      {
        heading: 'Short links',
        body:
          'Shorten a link here and every click through it is counted. You can also turn on automatic shortening, and every link in a published post becomes a short link as it goes out.',
      },
      {
        heading: 'Campaign tags',
        example: {
          title: 'Which post actually sold anything',
          body:
            'Tag a spring campaign once, and every link in those posts arrives at your site labelled. Your web analytics then shows that the Thursday LinkedIn post brought 40 visitors and two sign-ups, while the post with three times the likes brought none.',
        },
        body:
          'Tags are appended to your links so your web analytics can tell you which post sent which visitor. Set them once per campaign rather than editing each URL by hand.',
      },
      {
        heading: 'What clicks tell you',
        body:
          'Clicks measure interest in the destination; likes and comments measure reaction to the post. They often disagree, and the disagreement is usually the useful part.',
      },
    ],
    related: ['analytics'],
  },
  {
    id: 'inbox',
    title: 'The unified inbox',
    category: 'Engagement',
    summary: 'Comments, direct messages and reviews from every connected account, in one list.',
    href: '/inbox',
    sections: [
      {
        heading: 'What arrives here',
        body:
          'Comments on your posts, direct messages, and reviews, from every account that supports them. Platforms differ: some have no message API at all, and those simply never appear rather than failing when you hit Send.',
      },
      {
        heading: 'How it stays current',
        body:
          'Platforms that can push send updates as they happen; the rest are polled every ten minutes. Sync now forces a sweep if you are waiting on something.',
      },
      {
        heading: 'Replying',
        example: {
          title: 'A question that arrives on a Friday night',
          body:
            'Someone messages your Instagram at 22:00 Friday. You reply Monday morning — 58 hours later — and the platform refuses it, because free-form replies close 24 hours after their last message. Answer inside the window, or wait for them to write again.',
        },
        body:
          'Replies go back to the platform the conversation came from, from the connected account it arrived on.',
        note:
          'Messaging platforms limit free-form replies to 24 hours after the person last wrote. After that a reply may be refused until they write again — a platform rule, not ours.',
      },
      {
        heading: 'Keeping it tidy',
        body:
          'Threads can be assigned to a team member and closed when dealt with, so a shared inbox does not turn into everyone assuming someone else answered.',
      },
    ],
    related: ['connecting-accounts', 'team-roles'],
  },
  {
    id: 'approvals',
    title: 'Approvals: who signs off before a post goes out',
    category: 'Your team',
    summary: 'Turn on sign-off, decide who can give it, and choose what a missed slot does.',
    href: '/settings',
    sections: [
      {
        heading: 'Turning it on',
        body:
          'Settings → Approvals has one switch. With it on, anyone without permission to publish has their posts queued for approval instead of scheduled — keeping the date and time they chose.',
      },
      {
        heading: 'Who is affected',
        example: {
          title: 'Why nothing changed when you turned it on',
          body:
            'A two-person account where both are administrators sees no difference: administrators can publish, so approval never applies to them. Invite a Content Creator and their next scheduled post arrives in your approval queue instead of the calendar.',
        },
        body:
          'Approval applies to people who cannot publish. Owners, administrators and managers hold that permission by default, so their posts are unaffected. That is why turning approval on in a one-person account appears to do nothing: there is nobody it applies to yet.',
      },
      {
        heading: 'Who can approve',
        body:
          'Anyone whose role carries the Approve posts permission — by default Owner, Administrator and Manager. Change it per role under Roles; each organization has its own copy of every role, so a change here affects nobody else.',
        note:
          'The Client role deliberately cannot approve. A client reviewing an agency’s work sees it; sign-off stays with the agency unless you grant it.',
      },
      {
        heading: 'When the moment passes',
        body:
          'If a post is still unapproved when its scheduled time arrives, it is either dropped or allowed out late — your choice, next to the approval switch. Dropping is the safer default; publishing late suits recurring content where the date matters less than the post.',
      },
    ],
    related: ['team-roles', 'scheduling'],
  },
  {
    id: 'team-roles',
    title: 'Team, roles and permissions',
    category: 'Your team',
    summary: 'Invite people, and decide exactly what each kind of member can see and do.',
    href: '/users',
    sections: [
      {
        heading: 'Inviting',
        steps: [
          { text: 'Users → Invite user, with the address and the role they should have.', href: '/users', hrefLabel: 'Open Users' },
          { text: 'They receive a link. Nothing exists in your team until they accept.' },
          { text: 'An invitation lasts 15 days; re-send from the row’s menu if it expires or never arrives.' },
        ],
        note:
          'Re-sending issues a new link and retires the old one, so a stale link cannot be used later.',
      },
      {
        heading: 'Roles are yours to shape',
        example: {
          title: 'A freelancer who writes but does not publish',
          body:
            'Invite them as Content Creator, leave Publish posts off, and turn approval on. They can write and schedule freely; every post waits for a manager. Remove the Approve posts permission from Manager later and only owners sign off — your copy of Manager, nobody else’s.',
        },
        body:
          'Every organization gets its own copy of the standard roles, so editing Manager changes your Manager and nobody else’s. Under Roles you decide both what each role can do and which pages it sees.',
      },
      {
        heading: 'Pages follow permissions',
        body:
          'A page hidden from a role is closed to that role, not merely hidden from the menu — typing the address gets the same refusal. The one exception is a member’s own preferences, which everyone keeps regardless of role.',
      },
      {
        heading: 'Removing someone',
        body:
          'Removing a person takes them off this organization only. Their account and any other organizations they belong to are untouched.',
      },
    ],
    related: ['approvals', 'account-types'],
  },
  {
    id: 'analytics',
    title: 'Analytics',
    category: 'Measuring',
    summary: 'What the numbers are, where they come from, and why they move.',
    href: '/analytics',
    sections: [
      {
        heading: 'Where the numbers come from',
        body:
          'Each platform reports its own metrics for your posts and accounts, and they are collected on a schedule rather than on demand. Recent numbers therefore keep changing for a day or two after a post goes out — that is the platform still counting, not an error here.',
      },
      {
        heading: 'Post metrics and account metrics',
        body:
          'Post metrics answer "did this land". Account metrics — followers, growth — answer "is this working over months". A single post rarely moves the second, which is the point of watching both.',
      },
      {
        heading: 'Comparing platforms carefully',
        example: {
          title: 'The same post, two very different numbers',
          body:
            'A post shows 12,000 impressions on Facebook and 900 on LinkedIn. That is not a hundredfold difference in performance: the two count a view differently and the audiences differ in size. Compare this week’s LinkedIn against last week’s LinkedIn.',
        },
        body:
          'An impression does not mean the same thing on two platforms, and engagement rates are calculated differently by each. Compare a platform against its own past, not against another platform.',
      },
      {
        heading: 'For agencies',
        body:
          'Choose a client to see their accounts. Each client’s figures stay their own.',
      },
    ],
    related: ['competitors', 'links'],
  },
  {
    id: 'competitors',
    title: 'Competitor tracking',
    category: 'Measuring',
    summary: 'Watch public accounts in your field, and see what works for them.',
    href: '/competitors',
    sections: [
      {
        heading: 'What is tracked',
        body:
          'Public profiles and public posts: follower counts over time, how often they post, and which of their posts drew the most reaction. Only what anyone could see by visiting the profile.',
      },
      {
        heading: 'How to use it',
        example: {
          title: 'Reading a rival’s week',
          body:
            'A competitor posts twice a week and their best post is always a short customer story. The lesson is not "post twice a week" — it is that your shared audience reacts to customer stories, which you can test on your own accounts next Tuesday.',
        },
        body:
          'The useful signal is rarely their follower count. It is which formats and subjects earn reaction in your field — read that as evidence about the audience you share, not as a scoreboard.',
      },
      {
        heading: 'Refreshing',
        body:
          'Tracked accounts are refreshed on a schedule. Adding one starts collecting from that day; it cannot recover history from before you added it.',
        note: 'Stopping tracking removes the history collected for that competitor along with it.',
      },
    ],
    related: ['analytics'],
  },
  {
    id: 'account-types',
    title: 'Creator, company and agency accounts',
    category: 'Your account',
    summary: 'Three kinds of account, and what each one changes.',
    href: '/settings',
    sections: [
      {
        heading: 'Which is which',
        body:
          'A creator account is one person publishing from their own accounts — free, and a workspace of one. A company account is an in-house team running its own brand. An agency account manages separate client workspaces, each with its own accounts, posts and figures.',
      },
      {
        heading: 'What changes',
        body:
          'The menu and the settings follow the type. A creator has no clients to manage, no company profile to fill in and no approval chain, so those never appear. An agency gains Clients, and its analytics ask which client you mean.',
      },
      {
        heading: 'Creator accounts are reviewed',
        example: {
          title: 'Your first day as a creator',
          body:
            'You sign up, connect two accounts and schedule Monday 09:00 — all before approval. Approval lands Sunday; the post goes out Monday at 09:00 by itself. Had approval come Monday at 10:00, your organization’s missed-slot setting would decide whether it went out late or was dropped.',
        },
        body:
          'A new creator account can connect accounts, write, schedule and see analytics straight away, but nothing publishes until it is approved. Scheduled posts are held rather than failed, and go out by themselves once approval lands. You are emailed either way.',
      },
    ],
    related: ['team-roles', 'billing'],
  },
  {
    id: 'billing',
    title: 'Plans, trials and billing',
    category: 'Your account',
    summary: 'What a plan limits, what a trial does, and how currency is decided.',
    href: '/billing',
    sections: [
      {
        heading: 'What a plan controls',
        body:
          'How many social accounts you can connect, how many posts you can publish each month, how many people you can invite, and — for agencies — how many clients. Reaching a limit stops new work rather than removing existing work.',
      },
      {
        heading: 'Trials',
        example: {
          title: 'When a trial ends',
          body:
            'Day 15 arrives with no plan chosen: scheduled posts stop going out and the calendar keeps every one of them. Choose a plan and they resume — with the missed ones subject to your missed-slot setting, not silently published all at once.',
        },
        body:
          'Paid plans start with a trial and no card. When it ends, publishing stops until a plan is chosen; nothing you have written is deleted. The free creator plan has no trial because there is nothing to expire.',
      },
      {
        heading: 'Currency',
        body:
          'Prices are set in USD. Visitors billed locally see their own currency, converted at the platform’s published rate. The converted figure is for display — the charge is settled against your account’s country.',
      },
    ],
    related: ['account-types'],
  },
];

/** One guide by id. Undefined rather than throwing: a stale topic must not break a page. */
export function findGuide(id: string): HelpGuide | undefined {
  return HELP_GUIDES.find((guide) => guide.id === id);
}

/** Guides grouped for the help centre, in the order the categories are declared. */
export const HELP_CATEGORY_ORDER: HelpCategory[] = [
  'Getting started',
  'Publishing',
  'Automation',
  'Engagement',
  'Measuring',
  'Your team',
  'Your account',
];
