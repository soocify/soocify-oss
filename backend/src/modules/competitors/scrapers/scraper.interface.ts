import { PublicPost, PublicProfile } from '../../../common/interfaces/platform.interface';

/**
 * Scrapes a platform's public web pages for competitor data.
 *
 * Used only where a platform publishes no API for accounts you have not connected.
 * Deliberate boundaries, because they are what keep this defensible and maintainable:
 *
 *  - Logged-out pages only. No credentials, no session cookies, no bypassing a login
 *    wall. Data a signed-out visitor cannot see is not collected.
 *  - Public profile and post metrics only. No personal data about individuals, no
 *    followers lists, no comment authors.
 *  - One request at a time, with a delay between them. These endpoints are not ours.
 *
 * Expect these to break. Platforms restructure their pages without notice, and every
 * scraper here parses an embedded JSON blob whose shape is not a contract. Failures are
 * recorded against the competitor row rather than thrown as if they were bugs.
 */
export interface PlatformScraper {
  readonly platform: string;

  /** Human-readable note on what this scraper can and cannot see. */
  readonly limitations: string;

  scrapeProfile(handle: string): Promise<PublicProfile>;
  scrapePosts(handle: string, days: number): Promise<PublicPost[]>;
}
