import { Logger } from '@nestjs/common';
import axios from 'axios';
import { PublicPost, PublicProfile } from '../../../common/interfaces/platform.interface';
import { PlatformScraper } from './scraper.interface';

/**
 * Instagram public profile scraper.
 *
 * Be aware before relying on this: Instagram is the most aggressively gated of the
 * platforms here. Signed-out profile requests are frequently answered with a login
 * redirect or a challenge page, and the rate at which that happens varies by IP
 * reputation and by hour. Treat a working response as luck, not as a contract.
 *
 * Meta publishes an official alternative that returns the same data reliably —
 * `business_discovery` on the Instagram Graph API, which needs the Facebook Login flow.
 * If Instagram competitor data matters commercially, that is the route that keeps
 * working.
 */
export class InstagramScraper implements PlatformScraper {
  readonly platform = 'instagram';
  readonly limitations =
    'Instagram frequently answers signed-out requests with a login wall, so this fails ' +
    'often and unpredictably. business_discovery on the Graph API is the reliable route.';

  private readonly logger = new Logger(InstagramScraper.name);

  constructor(private readonly userAgent: string) {}

  private async fetchProfile(handle: string): Promise<any> {
    const username = handle.replace(/^@/, '');

    // The web profile endpoint the site itself calls when rendering a profile. It
    // requires the app id header that the page sends; without it Instagram answers 400.
    const response = await axios.get(
      'https://www.instagram.com/api/v1/users/web_profile_info/',
      {
        params: { username },
        headers: {
          'User-Agent': this.userAgent,
          'X-IG-App-ID': process.env.INSTAGRAM_WEB_APP_ID || '936619743392459',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        timeout: 20000,
        validateStatus: status => status < 500,
      },
    );

    const user = response.data?.data?.user;

    if (!user) {
      throw new Error(
        `Instagram did not return public data for @${username} (HTTP ${response.status}). ` +
          `It commonly requires a login for signed-out requests — consider business_discovery.`,
      );
    }

    if (user.is_private) {
      throw new Error(`@${username} is a private account`);
    }

    return user;
  }

  async scrapeProfile(handle: string): Promise<PublicProfile> {
    const user = await this.fetchProfile(handle);

    return {
      platformAccountId: user.id,
      handle: user.username,
      displayName: user.full_name,
      profileImageUrl: user.profile_pic_url_hd || user.profile_pic_url,
      followerCount: user.edge_followed_by?.count,
      followingCount: user.edge_follow?.count,
      postsCount: user.edge_owner_to_timeline_media?.count,
      raw: { isVerified: user.is_verified, biography: user.biography },
    };
  }

  async scrapePosts(handle: string, days: number): Promise<PublicPost[]> {
    const user = await this.fetchProfile(handle);
    const edges = user.edge_owner_to_timeline_media?.edges || [];

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);

    return edges
      .map(({ node }: any) => ({
        platformPostId: node.id,
        content: node.edge_media_to_caption?.edges?.[0]?.node?.text || '',
        url: `https://www.instagram.com/p/${node.shortcode}/`,
        mediaUrls: [node.display_url].filter(Boolean),
        publishedAt: new Date(node.taken_at_timestamp * 1000),
        likes: node.edge_liked_by?.count ?? node.edge_media_preview_like?.count ?? 0,
        comments: node.edge_media_to_comment?.count || 0,
        // Instagram does not publish share counts anywhere.
        shares: 0,
        views: node.video_view_count ? String(node.video_view_count) : undefined,
        raw: { isVideo: node.is_video, productType: node.product_type },
      }))
      .filter((post: PublicPost) => post.publishedAt >= cutoff);
  }
}
