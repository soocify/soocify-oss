/**
 * OAuth scopes, in words.
 *
 * A consent list is only useful if it says what the permission lets us do. "Pages Read
 * User Content" is the scope string with the underscores taken out — it tells somebody
 * deciding whether to connect an account almost nothing, and the ones that sound
 * alarming are usually the mundane ones.
 *
 * Anything not listed falls back to the tidied scope string, which is honest if plain:
 * a new scope on the backend shows up as itself rather than silently disappearing.
 */
const LABELS: Record<string, string> = {
  bot: 'Add the Soocify bot to a server you manage, to post in its channels',
  'applications.commands': 'Add Soocify slash commands to that server',
  // Facebook / Meta
  public_profile: 'See your name and profile picture',
  pages_show_list: 'See which Pages you manage',
  pages_read_engagement: 'Read likes, comments and shares on your Pages',
  pages_manage_posts: 'Publish and schedule posts to your Pages',
  pages_manage_metadata: 'Read your Page settings',
  pages_read_user_content: 'Read comments and posts other people leave on your Pages',
  pages_manage_engagement: 'Reply to and moderate comments on your Pages',
  pages_messaging: 'Read and answer your Page messages in the inbox',
  read_insights: 'Read reach, impressions and engagement for analytics',
  instagram_basic: 'See the Instagram account linked to your Page',
  instagram_manage_messages: 'Read and answer your Instagram direct messages',
  instagram_manage_comments: 'Read and reply to your Instagram comments',
  instagram_manage_engagement: 'Like and unlike posts, Reels and comments on your behalf',
  instagram_manage_insights: 'Read your Instagram analytics',
  instagram_content_publish: 'Publish posts to your linked Instagram account',
  business_management: 'See the Business account your Pages belong to',
  ads_read: 'Read your ad campaigns and their performance',
  ads_management: 'Create and manage ad campaigns',
  pages_manage_ads: 'Manage ads for your Pages',

  // Instagram (API with Instagram Login)
  instagram_business_basic: 'See your Instagram profile and media',
  instagram_business_content_publish: 'Publish posts, Reels and Stories',
  instagram_business_manage_messages: 'Read and answer your direct messages',
  instagram_business_manage_comments: 'Read and reply to comments',
  instagram_business_manage_insights: 'Read your Instagram analytics',

  // X / Twitter
  'tweet.read': 'Read your posts',
  'tweet.write': 'Publish posts on your behalf',
  'users.read': 'See your profile',
  'offline.access': 'Stay connected without you signing in again',
  'media.write': 'Upload images and video',

  // LinkedIn
  openid: 'Confirm who you are',
  profile: 'See your name and profile picture',
  email: 'See your email address',
  w_member_social: 'Publish posts on your behalf',
  r_organization_admin: 'See the Pages you administer',
  w_organization_social: 'Publish posts to your Pages',

  // TikTok
  'user.info.basic': 'See your profile',
  'user.info.stats': 'Read your follower and video counts',
  'user.info.profile': 'See your bio and profile details',
  'video.upload': 'Upload video to your account as a draft',
  'video.publish': 'Publish video to your account',
  'video.list': 'Read your published videos and their stats',
  'discovery.cml.read': 'Browse Commercial Music Library tracks for your posts',

  // YouTube / Google
  'https://www.googleapis.com/auth/youtube.upload': 'Upload videos and Shorts to your channel',
  'https://www.googleapis.com/auth/youtube.readonly': 'Read your channel and video statistics',
  'https://www.googleapis.com/auth/business.manage': 'Manage and post to your business locations',

  // Threads
  threads_basic: 'See your Threads profile',
  threads_content_publish: 'Publish posts to Threads',
  threads_manage_insights: 'Read your Threads analytics',

  // Pinterest
  'boards:read': 'See your boards',
  'boards:write': 'Save Pins to your boards',
  'pins:read': 'Read your Pins and their stats',
  'pins:write': 'Create Pins on your boards',
  'user_accounts:read': 'See your profile',

  // Mastodon
  read: 'Read your account and timeline',
  write: 'Publish posts on your behalf',

  // Bluesky (AT Protocol OAuth)
  atproto: 'Verify your Bluesky identity',
  'transition:generic': 'Publish posts, upload media and read your feed and replies',
};

/** A scope in words, or the scope itself tidied up if it is one we have not named. */
export function describeScope(scope: string): string {
  const known = LABELS[scope];
  if (known) return known;

  // Google scopes are URLs; the last segment is the only part worth showing.
  const tail = scope.includes('/') ? scope.split('/').pop() || scope : scope;

  return tail.replace(/[_.:]/g, ' ');
}
