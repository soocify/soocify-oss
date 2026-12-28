import { Logger } from '@nestjs/common';
import axios from 'axios';
import { PublicPost, PublicProfile } from '../../../common/interfaces/platform.interface';
import { PlatformScraper } from './scraper.interface';

/**
 * Delegates to the soocify-scraper service, which renders pages in a real browser.
 *
 * Kept as a thin client on purpose. Browsers are memory-hungry and crash; running them
 * inside the API would mean a competitor sync could take the API down with it, and would
 * put Chromium's footprint on every deployment of the app. The scraper service scales and
 * restarts independently, and this class only speaks HTTP to it.
 *
 * One request per profile returns both the profile and its posts — a browser navigation
 * is the expensive part, so splitting them across two calls would double the cost and the
 * proxy bandwidth for no benefit.
 */
export class RemoteBrowserScraper implements PlatformScraper {
  readonly limitations: string;

  private readonly logger = new Logger(RemoteBrowserScraper.name);

  /** Cache within one sync so profile and post calls share a single navigation. */
  private lastResult: { key: string; data: any; at: number } | null = null;

  constructor(
    readonly platform: string,
    private readonly serviceUrl: string,
    private readonly authToken: string,
    limitations: string,
    private readonly timeoutMs = 120000,
  ) {
    this.limitations = limitations;
  }

  private async fetch(handle: string, days: number): Promise<any> {
    const key = `${this.platform}:${handle}:${days}`;

    // A sync calls scrapeProfile then scrapePosts back to back. Rendering twice would
    // double the proxy bandwidth, which is billed per GB, for identical data.
    if (this.lastResult && this.lastResult.key === key && Date.now() - this.lastResult.at < 60000) {
      return this.lastResult.data;
    }

    try {
      const response = await axios.post(
        `${this.serviceUrl.replace(/\/+$/, '')}/scrape`,
        { platform: this.platform, handle, days },
        {
          headers: { 'x-scraper-token': this.authToken },
          // Browser navigation through a residential proxy is slow; a short timeout
          // would abandon work that was about to succeed and waste the bandwidth spent.
          timeout: this.timeoutMs,
        },
      );

      this.lastResult = { key, data: response.data, at: Date.now() };
      return response.data;
    } catch (error: any) {
      // The service reports the platform's own reason — a checkpoint, a private account,
      // a renamed handle. Pass it through so it lands in the competitor's lastSyncError
      // rather than being flattened into "request failed".
      const reason =
        error?.response?.data?.message ||
        error?.message ||
        'scraper service unreachable';

      throw new Error(`${this.platform} scrape failed: ${reason}`);
    }
  }

  async scrapeProfile(handle: string): Promise<PublicProfile> {
    const result = await this.fetch(handle, 30);
    return result.profile;
  }

  async scrapePosts(handle: string, days: number): Promise<PublicPost[]> {
    const result = await this.fetch(handle, days);

    return (result.posts || []).map((post: any) => ({
      ...post,
      // The wire format carries ISO strings; everything downstream expects Dates.
      publishedAt: new Date(post.publishedAt),
    }));
  }
}
