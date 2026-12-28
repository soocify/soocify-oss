import { Logger } from '@nestjs/common';
import axios from 'axios';
import { PublicPost, PublicProfile } from '../../../common/interfaces/platform.interface';
import { PlatformScraper } from './scraper.interface';

/**
 * TikTok public profile scraper.
 *
 * A signed-out profile page ships its data as a JSON blob in
 * __UNIVERSAL_DATA_FOR_REHYDRATION__, which is how the page renders without a further
 * API call. That is what is read here — the same bytes any visitor receives.
 *
 * What this can see: follower/following/likes/video counts, and the videos listed on the
 * profile with their play, like, comment and share counts.
 *
 * What it cannot: anything behind the login wall, and any private account.
 */
export class TikTokScraper implements PlatformScraper {
  readonly platform = 'tiktok';
  readonly limitations =
    'Public profiles only. TikTok lists a limited number of recent videos to signed-out ' +
    'visitors, so post history is shallower than an API would give.';

  private readonly logger = new Logger(TikTokScraper.name);

  constructor(private readonly userAgent: string) {}

  private async fetchProfileData(handle: string): Promise<any> {
    const username = handle.replace(/^@/, '');
    const response = await axios.get(`https://www.tiktok.com/@${username}`, {
      headers: {
        'User-Agent': this.userAgent,
        'Accept-Language': 'en-US,en;q=0.9',
      },
      timeout: 20000,
      // A private or missing profile answers with a redirect or a 404 page rather than
      // an error status, so the body is inspected below instead of trusting the code.
      validateStatus: status => status < 500,
    });

    const match = String(response.data).match(
      /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application\/json">(.+?)<\/script>/s,
    );

    if (!match) {
      throw new Error(
        `TikTok did not return profile data for @${username}. The account may be private, ` +
          `renamed, or TikTok is serving a challenge page.`,
      );
    }

    const data = JSON.parse(match[1]);
    const scope = data?.__DEFAULT_SCOPE__ || {};
    const detail = scope['webapp.user-detail'];

    if (!detail?.userInfo?.user) {
      throw new Error(`No public TikTok profile found for @${username}`);
    }

    return detail;
  }

  async scrapeProfile(handle: string): Promise<PublicProfile> {
    const detail = await this.fetchProfileData(handle);
    const user = detail.userInfo.user;
    const stats = detail.userInfo.stats || {};

    return {
      platformAccountId: user.id,
      handle: user.uniqueId,
      displayName: user.nickname,
      profileImageUrl: user.avatarLarger || user.avatarMedium,
      followerCount: stats.followerCount,
      followingCount: stats.followingCount,
      postsCount: stats.videoCount,
      raw: { stats, verified: user.verified, signature: user.signature },
    };
  }

  /**
   * Videos shown on the signed-out profile page.
   *
   * TikTok does not include the video list in every response — it is sometimes loaded by
   * a second request the page makes after hydration, which we do not follow. An empty
   * result is therefore normal rather than an error, and the profile numbers still sync.
   */
  async scrapePosts(handle: string, days: number): Promise<PublicPost[]> {
    const detail = await this.fetchProfileData(handle);
    const username = detail.userInfo.user.uniqueId;
    const items = detail.itemList || [];

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);

    return items
      .map((item: any) => {
        const stats = item.stats || {};
        return {
          platformPostId: item.id,
          content: item.desc,
          url: `https://www.tiktok.com/@${username}/video/${item.id}`,
          mediaUrls: [item.video?.cover].filter(Boolean),
          publishedAt: new Date(Number(item.createTime) * 1000),
          likes: stats.diggCount || 0,
          comments: stats.commentCount || 0,
          shares: stats.shareCount || 0,
          views: stats.playCount ? String(stats.playCount) : undefined,
          raw: stats,
        };
      })
      .filter((post: PublicPost) => post.publishedAt >= cutoff);
  }
}
