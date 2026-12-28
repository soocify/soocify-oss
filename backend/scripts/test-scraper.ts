/**
 * Try a competitor scraper against a real public profile.
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register scripts/test-scraper.ts tiktok tiktok
 *   npx ts-node -r tsconfig-paths/register scripts/test-scraper.ts instagram instagram
 *
 * This calls the live site, so a failure here is information rather than a bug: these
 * scrapers parse an embedded JSON blob whose shape is not a contract, and Instagram in
 * particular answers signed-out requests with a login wall much of the time.
 */
import { TikTokScraper } from '../src/modules/competitors/scrapers/tiktok.scraper';
import { InstagramScraper } from '../src/modules/competitors/scrapers/instagram.scraper';

const USER_AGENT =
  process.env.COMPETITOR_SCRAPER_USER_AGENT ||
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

(async () => {
  const [, , platform = 'tiktok', handle = 'tiktok'] = process.argv;

  const scraper =
    platform === 'instagram' ? new InstagramScraper(USER_AGENT) : new TikTokScraper(USER_AGENT);

  console.log(`\nScraping ${platform} @${handle.replace(/^@/, '')}\n`);

  try {
    const profile = await scraper.scrapeProfile(handle);
    console.log(`  name      : ${profile.displayName} (@${profile.handle})`);
    console.log(`  id        : ${profile.platformAccountId}`);
    console.log(`  followers : ${profile.followerCount?.toLocaleString() ?? '—'}`);
    console.log(`  following : ${profile.followingCount?.toLocaleString() ?? '—'}`);
    console.log(`  posts     : ${profile.postsCount?.toLocaleString() ?? '—'}`);
  } catch (error: any) {
    console.log(`  PROFILE FAILED: ${error.message}`);
    process.exit(1);
  }

  try {
    const posts = await scraper.scrapePosts(handle, 90);
    const engagement = posts.reduce(
      (sum, post) => sum + (post.likes || 0) + (post.comments || 0) + (post.shares || 0),
      0,
    );

    console.log(`\n  posts in 90d : ${posts.length}`);
    console.log(`  engagement   : ${engagement.toLocaleString()}`);

    if (posts.length > 0) {
      const newest = posts[0];
      console.log(
        `  newest       : ${newest.publishedAt.toISOString().slice(0, 10)} — ` +
          `${(newest.content || '').slice(0, 60)}`,
      );
      console.log(
        `                 ${newest.likes} likes, ${newest.comments} comments, ` +
          `${newest.shares} shares, ${newest.views ?? '—'} views`,
      );
    } else {
      // Normal for TikTok: the video list is not always in the profile payload.
      console.log('  (no posts in the payload — the profile numbers above are still usable)');
    }
  } catch (error: any) {
    console.log(`\n  POSTS FAILED: ${error.message}`);
  }

  console.log('');
  process.exit(0);
})();
