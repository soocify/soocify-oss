import { Injectable, Logger, Optional } from '@nestjs/common';
import { PlatformType } from '../../../common/enums';
import { IPlatformAdapter } from '../../../common/interfaces/platform.interface';
import { OAuthTokenService } from '../../../common/services/oauth-token.service';
import { FacebookAdapter } from './facebook.adapter';
import { InstagramAdapter } from './instagram.adapter';
import { TwitterAdapter } from './twitter.adapter';
import { LinkedInAdapter } from './linkedin.adapter';
import { YouTubeAdapter } from './youtube.adapter';
import { TikTokAdapter } from './tiktok.adapter';
import { MediaService } from '../../media/media.service';
import { ThreadsAdapter } from './threads.adapter';
import { BlueskyAdapter } from './bluesky.adapter';
import { BlueskyOAuthService } from './bluesky-oauth.service';
import { MastodonAdapter } from './mastodon.adapter';
import { PinterestAdapter } from './pinterest.adapter';
import { GoogleBusinessAdapter } from './google-business.adapter';
import { WhatsAppAdapter } from './whatsapp.adapter';
import { DiscordAdapter } from './discord.adapter';

/**
 * Factory for creating and managing platform adapters
 * Implements singleton pattern for each adapter type
 */
@Injectable()
export class PlatformAdapterFactory {
  private readonly logger = new Logger(PlatformAdapterFactory.name);
  private adapters: Map<PlatformType, IPlatformAdapter> = new Map();

  constructor(
    private readonly oauthTokenService: OAuthTokenService,
    @Optional() private readonly blueskyOAuthService?: BlueskyOAuthService,
    @Optional() private readonly mediaService?: MediaService,
  ) {
    this.initializeAdapters();
  }

  private tiktokAdapter(): TikTokAdapter {
    const adapter = new TikTokAdapter();
    const media = this.mediaService;
    if (media) {
      adapter.setImageConverter((url) => media.jpegCopy(url));
      adapter.setSlideshowMaker((urls) => media.slideshowVideo(urls));
    }
    return adapter;
  }

  /**
   * Initialize all platform adapters
   */
  private initializeAdapters(): void {
    this.logger.log('Initializing platform adapters...');

    const adapters = [
      new FacebookAdapter(),
      new InstagramAdapter(),
      new TwitterAdapter(),
      new LinkedInAdapter(),
      new YouTubeAdapter(),
      this.tiktokAdapter(),
      new ThreadsAdapter(),
      new BlueskyAdapter(this.blueskyOAuthService),
      new MastodonAdapter(),
      new PinterestAdapter(),
      new GoogleBusinessAdapter(),
      new WhatsAppAdapter(),
      new DiscordAdapter(),
    ];

    adapters.forEach(adapter => {
      // Inject OAuth service into each adapter
      adapter.setOAuthTokenService(this.oauthTokenService);
      this.adapters.set(adapter.platform, adapter);
      this.logger.log(`Registered ${adapter.platform} adapter`);
    });

    this.logger.log(`Successfully initialized ${this.adapters.size} platform adapters`);
  }

  /**
   * Get adapter for a specific platform
   */
  getAdapter(platform: PlatformType): IPlatformAdapter {
    const adapter = this.adapters.get(platform);

    if (!adapter) {
      throw new Error(`No adapter found for platform: ${platform}`);
    }

    return adapter;
  }

  /**
   * Get all available adapters
   */
  getAllAdapters(): IPlatformAdapter[] {
    return Array.from(this.adapters.values());
  }

  /**
   * Get all supported platforms
   */
  getSupportedPlatforms(): PlatformType[] {
    return Array.from(this.adapters.keys());
  }

  /**
   * Check if a platform is supported
   */
  isPlatformSupported(platform: PlatformType): boolean {
    return this.adapters.has(platform);
  }

  /**
   * Get posting limits for a platform
   */
  getPostingLimits(platform: PlatformType) {
    const adapter = this.getAdapter(platform);
    return adapter.getPostingLimits();
  }

  /**
   * Get all posting limits
   */
  getAllPostingLimits(): Record<PlatformType, ReturnType<IPlatformAdapter['getPostingLimits']>> {
    const limits: any = {};

    this.adapters.forEach((adapter, platform) => {
      limits[platform] = adapter.getPostingLimits();
    });

    return limits;
  }
}
