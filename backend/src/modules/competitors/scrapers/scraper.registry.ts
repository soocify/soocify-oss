import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformScraper } from './scraper.interface';
import { TikTokScraper } from './tiktok.scraper';
import { InstagramScraper } from './instagram.scraper';
import { RemoteBrowserScraper } from './remote-browser.scraper';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

/**
 * Scrapers for platforms with no competitor API.
 *
 * Disabled unless COMPETITOR_SCRAPING_ENABLED is true. That default is deliberate:
 * scraping breaches these platforms' developer terms, and the same organisation usually
 * holds API access for publishing on them. Losing an app over competitor data is a poor
 * trade, so switching this on has to be a decision someone makes explicitly.
 *
 * Requests are serialised with a delay between them. Concurrency is what turns scraping
 * into something the platform notices and blocks.
 */
@Injectable()
export class ScraperRegistry {
  private readonly logger = new Logger(ScraperRegistry.name);
  private readonly scrapers = new Map<string, PlatformScraper>();
  private readonly enabled: boolean;
  private readonly delayMs: number;

  /** Serialises every scrape across the process, whichever platform it targets. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly configService: ConfigService) {
    this.enabled =
      String(this.configService.get('COMPETITOR_SCRAPING_ENABLED') || '').toLowerCase() ===
      'true';
    this.delayMs = Number(this.configService.get('COMPETITOR_SCRAPER_DELAY_MS') || 3000);

    const userAgent =
      this.configService.get<string>('COMPETITOR_SCRAPER_USER_AGENT') || DEFAULT_USER_AGENT;

    // HTTP scrapers first: no browser, no proxy bandwidth, milliseconds instead of
    // tens of seconds. They only reach what a plain request can see.
    for (const scraper of [new TikTokScraper(userAgent), new InstagramScraper(userAgent)]) {
      this.scrapers.set(scraper.platform, scraper);
    }

    // The browser service supersedes them where it is configured, and adds Facebook,
    // which refuses non-browser clients outright.
    const serviceUrl = (this.configService.get<string>('SCRAPER_SERVICE_URL') || '').trim();
    const serviceToken = (this.configService.get<string>('SCRAPER_AUTH_TOKEN') || '').trim();

    if (serviceUrl && serviceToken) {
      const browserBacked: Array<[string, string]> = [
        ['facebook', 'Follower counts are reliable; post-level engagement often is not.'],
        ['instagram', 'Public accounts only. Checkpoints happen unpredictably.'],
        ['tiktok', 'Public profiles only; a limited number of recent videos.'],
      ];

      // Sized against the service's own retry budget, not against one scrape. A clean
      // Instagram run takes about 45s, but the service retries on up to three proxy
      // exits and a failing exit costs its full navigation timeout (60s) before the next
      // is tried. At 120s the call was abandoned mid-retry, which spent the bandwidth and
      // returned nothing.
      const scrapeTimeoutMs = Number(
        this.configService.get<string>('SCRAPER_TIMEOUT_MS') || 300000,
      );

      for (const [platform, limitations] of browserBacked) {
        this.scrapers.set(
          platform,
          new RemoteBrowserScraper(
            platform,
            serviceUrl,
            serviceToken,
            limitations,
            scrapeTimeoutMs,
          ),
        );
      }

      this.logger.log(`Browser scraper service configured at ${serviceUrl}`);
    } else if (this.enabled) {
      this.logger.warn(
        'SCRAPER_SERVICE_URL is not set, so only the HTTP scrapers are available. ' +
          'Facebook needs the browser service — plain requests to it answer HTTP 400.',
      );
    }

    if (this.enabled) {
      this.logger.warn(
        `Competitor scraping is ENABLED for: ${[...this.scrapers.keys()].join(', ')}. ` +
          `This breaches those platforms' developer terms and can put API access for ` +
          `publishing at risk.`,
      );
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  supports(platform: string): boolean {
    return this.enabled && this.scrapers.has(platform);
  }

  /** Platforms that can be scraped, whether or not scraping is currently switched on. */
  availablePlatforms(): Array<{ platform: string; limitations: string }> {
    return [...this.scrapers.values()].map(scraper => ({
      platform: scraper.platform,
      limitations: scraper.limitations,
    }));
  }

  get(platform: string): PlatformScraper {
    const scraper = this.scrapers.get(platform);

    if (!this.enabled) {
      throw new Error(
        'Competitor scraping is disabled. Set COMPETITOR_SCRAPING_ENABLED=true to use it.',
      );
    }

    if (!scraper) {
      throw new Error(`No scraper for ${platform}`);
    }

    return scraper;
  }

  /**
   * Run a scrape on the shared queue, spaced by the configured delay.
   *
   * Every caller waits its turn, so a sync over twenty competitors becomes a slow
   * sequence rather than a burst — which is the difference between being tolerated and
   * being blocked.
   */
  async run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      await new Promise(resolve => setTimeout(resolve, this.delayMs));
      return work();
    });

    // Keep the chain alive even when a scrape fails, or one failure stalls every
    // subsequent request behind a rejected promise.
    this.queue = result.catch(() => undefined);

    return result;
  }
}
