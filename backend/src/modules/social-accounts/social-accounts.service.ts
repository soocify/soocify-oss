import { publicFetchOptions } from '../../common/utils/public-fetch';
import * as nodeCrypto from 'crypto';
import { Injectable, NotFoundException, BadRequestException, ForbiddenException, Logger, Optional } from '@nestjs/common';
import { fitHashtagsToPlatform } from '../../common/constants/hashtag-limits';
import axios from 'axios';
import { setYoutubeThumbnail } from './adapters/youtube-thumbnail';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { SocialAccount } from './entities/social-account.entity';
import { ConnectAccountDto } from './dto/connect-account.dto';
import { ConnectBlueskyDto } from './dto/connect-bluesky.dto';
import { ConnectWhatsAppDto } from './dto/connect-whatsapp.dto';
import { ContentType, PlatformType, PostStatus, PublishStatus } from '@/common/enums';
import { getErrorMessage } from '@/common/utils';
import {
  instagramGraphUrlFor,
  INSTAGRAM_MEDIA_METRICS,
  publishToInstagram,
} from './adapters/instagram-api';
import { publishFacebookStory } from './adapters/facebook-stories';
import { PlatformAdapterFactory } from './adapters/platform-adapter.factory';
import { BlueskyOAuthService } from './adapters/bluesky-oauth.service';
import { PublishGateService } from '../organizations/publish-gate.service';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { SyncLogsService } from '../sync-logs/sync-logs.service';
import {
  SyncOperation,
  SyncStatus,
  SyncTrigger,
} from '../sync-logs/entities/channel-sync-log.entity';
import {
  PlatformAudienceMetrics,
  PlatformOAuthData,
} from '@/common/interfaces/platform.interface';
import { Post } from '@/modules/posts/entities/post.entity';
import { PostPlatform } from '@/modules/posts/entities/post-platform.entity';

@Injectable()
export class SocialAccountsService {
  private readonly logger = new Logger(SocialAccountsService.name);

  constructor(
    @InjectRepository(SocialAccount)
    private socialAccountRepository: Repository<SocialAccount>,
    @InjectRepository(Post)
    private postRepository: Repository<Post>,
    @InjectRepository(PostPlatform)
    private postPlatformRepository: Repository<PostPlatform>,
    private configService: ConfigService,
    private platformAdapterFactory: PlatformAdapterFactory,
    private publishGate: PublishGateService,
    private limitsService: SubscriptionLimitsService,
    private syncLogs: SyncLogsService,
    @Optional() private readonly blueskyOAuthService?: BlueskyOAuthService,
  ) {}

  private blueskyOAuth(): BlueskyOAuthService {
    if (!this.blueskyOAuthService) {
      return new BlueskyOAuthService(this.configService);
    }
    return this.blueskyOAuthService;
  }

  async getAccountsByOrganization(organizationId?: string): Promise<SocialAccount[]> {
    this.logger.log(`[Service - getAccountsByOrganization] Fetching accounts for organizationId: ${organizationId}`);

    const accounts = await this.socialAccountRepository.find({
      where: {organizationId },
      relations: ['organization'],
      order: { createdAt: 'DESC' },
    });

    const overLimitIds = organizationId
      ? await this.overPlanLimitAccountIds(organizationId)
      : new Set<string>();

    // Remove sensitive fields before returning
    return accounts.map(account => {
      const { accessToken, refreshToken, ...safeAccount } = account;
      return {
        ...safeAccount,
        // Stamped here rather than worked out by each screen, so the sidebar, the
        // analytics page and the channel list cannot disagree about which accounts
        // a downgraded plan still covers.
        isOverPlanLimit: overLimitIds.has(account.id),
      } as SocialAccount;
    });
  }

  /** Whether one account sits beyond the plan's allowance. */
  async isOverPlanLimit(accountId: string, organizationId: string): Promise<boolean> {
    const overLimit = await this.overPlanLimitAccountIds(organizationId);
    return overLimit.has(accountId);
  }

  /**
   * Refuse to act on a channel the plan no longer covers.
   *
   * Marking it in the UI was not enough — a greyed channel could still be opened
   * and read. This is the enforcement: its insights, syncs and publishing are
   * closed until the plan covers it again or another channel is disconnected.
   */
  async assertWithinPlan(accountId: string, organizationId: string): Promise<void> {
    if (await this.isOverPlanLimit(accountId, organizationId)) {
      throw new ForbiddenException(
        'This channel is not covered by your current plan. Upgrade, or disconnect another channel, to use it again.',
      );
    }
  }

  /** Delegates to the plan service, which owns this rule. */
  private async overPlanLimitAccountIds(organizationId: string): Promise<Set<string>> {
    return this.limitsService.overPlanLimitAccountIds(organizationId);
  }

  async getAccountByClientId(clientId: string, organizationId: string): Promise<SocialAccount[]> {
    return this.socialAccountRepository.find({ where: { clientId, organizationId } });
  }

  async getAllAccountsDebug(): Promise<any[]> {
    const accounts = await this.socialAccountRepository.find({
      relations: ['organization'],
      order: { createdAt: 'DESC' },
    });

    console.log(`[Debug] Total accounts in database: ${accounts.length}`);

    // Return accounts with organizationId visible but tokens hidden
    return accounts.map(account => ({
      id: account.id,
      platform: account.platform,
      accountName: account.accountName,
      accountId: account.accountId,
      organizationId: account.organizationId,
      organization: account.organization ? {
        id: account.organization.id,
        name: account.organization.name,
        parentOrgId: account.organization.parentOrgId,
      } : null,
      isActive: account.isActive,
      createdAt: account.createdAt,
    }));
  }

  async assignClient(
    id: string,
    organizationId: string,
    clientId: string | null,
  ): Promise<SocialAccount> {
    const account = await this.socialAccountRepository.findOne({
      where: { id, organizationId },
    });
    if (!account) {
      throw new NotFoundException('Social account not found');
    }
    account.clientId = (clientId || null) as any;
    const saved = await this.socialAccountRepository.save(account);
    const { accessToken, refreshToken, ...safeAccount } = saved;
    return safeAccount as SocialAccount;
  }

  async getTikTokCreatorInfo(accountId: string, organizationId: string) {
    const account = await this.getAccount(accountId, organizationId);
    if (account.platform !== PlatformType.TIKTOK) {
      throw new BadRequestException('Creator info is only available for TikTok accounts');
    }
    const fresh = await this.ensureFreshToken(account);
    const adapter = this.platformAdapterFactory.getAdapter(PlatformType.TIKTOK) as any;
    return adapter.getCreatorInfo(fresh);
  }

  async getPinterestBoards(accountId: string, organizationId: string) {
    const account = await this.getAccount(accountId, organizationId);
    if (account.platform !== PlatformType.PINTEREST) {
      throw new BadRequestException('Boards are only available for Pinterest accounts');
    }

    const fresh = await this.ensureFreshToken(account);
    const adapter = this.platformAdapterFactory.getAdapter(PlatformType.PINTEREST) as any;
    const boards = await adapter.listBoards(fresh);

    const existingDefault = fresh.metadata?.defaultBoardId;
    const defaultBoardId =
      (existingDefault && boards.some((b: any) => b.id === existingDefault)
        ? existingDefault
        : boards.find((b: any) => b.privacy === 'PUBLIC')?.id || boards[0]?.id) || null;

    await this.socialAccountRepository.update(fresh.id, {
      metadata: {
        ...(fresh.metadata || {}),
        defaultBoardId,
        boards,
      },
    });

    return { boards, defaultBoardId };
  }

  async createPinterestBoard(
    accountId: string,
    organizationId: string,
    input: { name: string; description?: string; privacy?: 'PUBLIC' | 'SECRET' },
  ) {
    const account = await this.getAccount(accountId, organizationId);
    if (account.platform !== PlatformType.PINTEREST) {
      throw new BadRequestException('Boards can only be created for Pinterest accounts');
    }

    const fresh = await this.ensureFreshToken(account);
    const adapter = this.platformAdapterFactory.getAdapter(PlatformType.PINTEREST) as any;
    try {
      const board = await adapter.createBoard(fresh, input);
      const existingBoards = Array.isArray(fresh.metadata?.boards) ? fresh.metadata.boards : [];
      const boards = [board, ...existingBoards.filter((b: any) => b.id !== board.id)];
      const defaultBoardId = fresh.metadata?.defaultBoardId || board.id;

      await this.socialAccountRepository.update(fresh.id, {
        metadata: {
          ...(fresh.metadata || {}),
          defaultBoardId,
          boards,
        },
      });

      return board;
    } catch (error: any) {
      const msg = error?.response?.data?.message || getErrorMessage(error);
      throw new BadRequestException(`Failed to create Pinterest board: ${msg}`);
    }
  }

  async getTikTokCommercialMusic(params: {
    genre?: string;
    countryCode?: string;
    dateRange?: '1DAY' | '7DAY' | '30DAY' | '90DAY';
  }) {
    const adapter = this.platformAdapterFactory.getAdapter(PlatformType.TIKTOK) as any;
    try {
      return await adapter.getCommercialMusicTracks(params);
    } catch (error: any) {
      const msg = error?.response?.data?.error?.message || getErrorMessage(error);
      throw new BadRequestException(`Failed to load TikTok Commercial Music Library: ${msg}`);
    }
  }

  async getAccount(id: string, organizationId: string): Promise<SocialAccount> {
    console.log(`[getAccount] Looking for account ID: ${id}, user's organizationId: ${organizationId}`);

    // First try to find the account by ID only
    const account = await this.socialAccountRepository.findOne({
      where: { id },
      relations: ['organization'],
    });

    console.log(account)

    if (!account) {
      console.log(`[getAccount] Account not found`);
      throw new NotFoundException('Social account not found');
    }

    console.log(`[getAccount] Account found - belongs to organizationId: ${account.organizationId}`);

    // Check if user has access to this account
    // User can access if:
    // 1. Account belongs to their organization (same org)
    // 2. Account belongs to a client organization (child org) managed by their agency
    if (account.organizationId === organizationId) {
      console.log(`[getAccount] ✅ Direct access - account belongs to user's organization`);
      // Flagged rather than refused: the page needs to load in order to explain
      // why the channel is locked and offer the upgrade. The data and action
      // endpoints below are what actually refuse.
      account.isOverPlanLimit = await this.isOverPlanLimit(id, organizationId);
      return account;
    }

    // Check if the account's organization is a child of the user's organization
    if (account.organization?.id === organizationId) {
      console.log(`[getAccount] ✅ Agency access - account belongs to client organization managed by user's agency`);
      return account;
    }

    // If we have the organization relation but no parentOrgId, user doesn't have access
    console.log(`[getAccount] ❌ Access denied - account belongs to different organization`);
    console.log(`[getAccount] Account org: ${account.organizationId}, Account parent org: ${account.organization?.parentOrgId}`);
    throw new NotFoundException('Social account not found or access denied');
  }

  private linkedinCredentials(mode?: string): {
    mode: 'personal' | 'community';
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    scope: string;
  } {
    if (mode === 'community') {
      const clientId = this.configService.get<string>('LINKEDIN_COMMUNITY_CLIENT_ID') || '';
      const clientSecret =
        this.configService.get<string>('LINKEDIN_COMMUNITY_CLIENT_SECRET') || '';
      if (!clientId || !clientSecret) {
        throw new BadRequestException(
          'LinkedIn Company Page OAuth is not configured. Set LINKEDIN_COMMUNITY_CLIENT_ID and LINKEDIN_COMMUNITY_CLIENT_SECRET in your .env file.',
        );
      }
      return {
        mode: 'community',
        clientId,
        clientSecret,
        redirectUri:
          this.configService.get<string>('LINKEDIN_COMMUNITY_REDIRECT_URI') ||
          this.redirectUriFor('linkedin'),
        scope:
          this.configService.get<string>('LINKEDIN_COMMUNITY_SCOPE') ||
          'r_organization_admin w_organization_social rw_organization_admin r_organization_social w_member_social r_basicprofile',
      };
    }

    return {
      mode: 'personal',
      clientId: this.configService.get<string>('LINKEDIN_CLIENT_ID') || '',
      clientSecret: this.configService.get<string>('LINKEDIN_CLIENT_SECRET') || '',
      redirectUri: this.redirectUriFor('linkedin'),
      scope: this.scopeFor('linkedin'),
    };
  }

  async getOAuthUrl(
    platform: string,
    organizationId: string,
    userId: string,
    clientId?: string,
    mode?: string,
    handle?: string,
  ): Promise<string> {
    // For agency accounts, clientId is the actual client's ID
    // Do NOT default clientId to organizationId to avoid FK violations
    const finalClientId = (clientId && clientId.trim()) ? clientId : undefined;

    if (platform === 'bluesky') {
      return this.blueskyOAuth().createAuthorizationUrl({
        organizationId,
        userId,
        clientId: finalClientId,
        handleOrPds: handle,
      });
    }

    // Generate code_verifier for Twitter PKCE (if needed)
    const crypto = require('crypto');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    const linkedinMode = platform === 'linkedin' && mode === 'community' ? 'community' : 'personal';

    // Generate state for OAuth. It is signed: the callback is public and trusts the
    // workspace named in it, so an unsigned state let anyone connect their own account
    // into somebody else's workspace.
    const statePayload = Buffer.from(
      JSON.stringify({
        organizationId,
        userId,
        clientId: finalClientId,
        platform,
        linkedinMode: platform === 'linkedin' ? linkedinMode : undefined,
        timestamp: Date.now(),
        codeVerifier: platform === 'twitter' ? codeVerifier : undefined,
      }),
    ).toString('base64url');
    const state = `${statePayload}.${this.signOAuthState(statePayload)}`;

    // Get OAuth URLs based on platform
    const facebookAppId = this.configService.get('FACEBOOK_APP_ID');
    const apiUrl = this.configService.get('API_URL');

    console.log('[OAuth Debug] Platform:', platform);
    console.log('[OAuth Debug] Facebook App ID:', facebookAppId);
    console.log('[OAuth Debug] API URL:', apiUrl);

    if (platform === 'facebook' && !facebookAppId) {
      throw new BadRequestException('Facebook App ID is not configured. Please set FACEBOOK_APP_ID in your .env file.');
    }

    // Instagram Login authorizes at instagram.com, which only accepts the Instagram app
    // id issued by the Instagram product — the Meta app id is rejected there with the
    // opaque "Invalid platform app", so it is caught here instead.
    if (platform === 'instagram') {
      const instagramClientId = this.configService.get('INSTAGRAM_CLIENT_ID');

      if (!instagramClientId) {
        throw new BadRequestException(
          'Instagram App ID is not configured. Set INSTAGRAM_CLIENT_ID to the Instagram app ID ' +
            'from Meta App Dashboard > Instagram > API setup with Instagram login.',
        );
      }

      if (instagramClientId === facebookAppId) {
        throw new BadRequestException(
          'INSTAGRAM_CLIENT_ID is set to the Facebook app ID. Instagram Login needs the separate ' +
            'Instagram app ID (and its own secret) from Meta App Dashboard > Instagram > ' +
            'API setup with Instagram login > Set up Instagram business login.',
        );
      }
    }

    // Normalize API base URL to avoid double slashes in redirect URIs
    const apiUrlBase = (this.configService.get('API_URL') || '').replace(/\/+$/, '');

    const oauthConfigs = {
      facebook: {
        authUrl: 'https://www.facebook.com/v18.0/dialog/oauth',
        clientId: facebookAppId,
        redirectUri: this.redirectUriFor('facebook'),
        // Comprehensive Page permissions similar to other platforms
        // For Admins/Developers/Testers: Full permissions work without App Review
        // For regular users: Some permissions require App Review
        // read_insights is what unlocks /{post-id}/insights — without it impressions,
        // reach and engagement come back as a permissions error and analytics read zero.
        // instagram_basic is what unlocks business_discovery — reading public Instagram
        // Business profiles through the Page that owns your own IG account. It is the
        // official route to competitor data on Instagram, and the only one that does not
        // break when Meta reshuffles its web payloads.
        // pages_messaging is what carries Page direct messages into the inbox. Without
        // it comments sync and conversations come back empty, which reads as "no
        // messages" rather than as a missing permission.
        // Overridable, because which of these are even valid depends on the products
        // added to the Meta app: pages_messaging needs Messenger, instagram_basic needs
        // the Instagram product. An app without them gets "Invalid Scopes" and silently
        // grants nothing for those two.
        scope: this.scopeFor('facebook'),
      },
      instagram: {
        // Instagram API with Instagram Login (NEW - Jan 2025)
        // Uses direct Instagram OAuth for Business/Creator accounts
        // No Facebook Page required with this new API
        authUrl: 'https://www.instagram.com/oauth/authorize',
        // No Facebook-app-id fallback: instagram.com/oauth rejects it, and the token
        // exchange below reads INSTAGRAM_CLIENT_ID with no fallback either.
        clientId: this.configService.get('INSTAGRAM_CLIENT_ID'),
        redirectUri: this.redirectUriFor('instagram'),
        // New scope values for Instagram API with Instagram Login
        // These replace the old business_* scopes (deprecated Jan 27, 2025)
        scope: this.scopeFor('instagram'),
      },
      twitter: {
        authUrl: 'https://twitter.com/i/oauth2/authorize',
        clientId: this.configService.get('TWITTER_CLIENT_ID'),
        redirectUri: this.redirectUriFor('twitter'),
        scope: this.scopeFor('twitter'),
      },
      linkedin: (() => {
        if (platform !== 'linkedin') {
          return {
            authUrl: 'https://www.linkedin.com/oauth/v2/authorization',
            clientId: this.configService.get('LINKEDIN_CLIENT_ID'),
            redirectUri: this.redirectUriFor('linkedin'),
            scope: this.scopeFor('linkedin'),
          };
        }
        const li = this.linkedinCredentials(linkedinMode);
        return {
          authUrl: 'https://www.linkedin.com/oauth/v2/authorization',
          clientId: li.clientId,
          redirectUri: li.redirectUri,
          scope: li.scope,
        };
      })(),
      tiktok: {
        // v2 authorize endpoint; the pre-v2 path no longer issues codes.
        authUrl: 'https://www.tiktok.com/v2/auth/authorize/',
        clientId: this.configService.get('TIKTOK_CLIENT_KEY'),
        redirectUri: this.redirectUriFor('tiktok'),
        scope: this.scopeFor('tiktok'),
      },
      youtube: {
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        clientId: this.configService.get('GOOGLE_CLIENT_ID'),
        redirectUri: this.redirectUriFor('youtube'),
        scope: this.scopeFor('youtube'),
      },
      threads: {
        authUrl: 'https://threads.net/oauth/authorize',
        clientId: this.configService.get('THREADS_APP_ID'),
        redirectUri: this.redirectUriFor('threads'),
        scope: this.scopeFor('threads'),
      },
      pinterest: {
        authUrl: 'https://www.pinterest.com/oauth/',
        clientId: this.configService.get('PINTEREST_APP_ID'),
        redirectUri: this.redirectUriFor('pinterest'),
        scope: this.scopeFor('pinterest'),
      },
      google_business: {
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        clientId: this.configService.get('GOOGLE_CLIENT_ID'),
        redirectUri: this.redirectUriFor('google_business'),
        scope: this.scopeFor('google_business'),
      },
      mastodon: {
        // Mastodon is federated; the instance is chosen by the user and its client
        // credentials are registered per instance before this URL is built.
        authUrl: `${(this.configService.get('MASTODON_INSTANCE_URL') || 'https://mastodon.social').replace(/\/+$/, '')}/oauth/authorize`,
        clientId: this.configService.get('MASTODON_CLIENT_ID'),
        redirectUri: this.redirectUriFor('mastodon'),
        scope: this.scopeFor('mastodon'),
      },
    };

    const config = oauthConfigs[platform as keyof typeof oauthConfigs];
    if (!config) {
      throw new BadRequestException('Unsupported platform');
    }

    // Build OAuth URL
    const params = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      response_type: 'code',
      scope: config.scope,
      state: state,
    } as Record<string, string>);

    // TikTok uses client_key instead of client_id
    if (platform == 'tiktok') {
      params.append('client_key', config.clientId);
      params.delete('client_id');
    }

    // Add platform-specific parameters
    if (platform === 'facebook') {
      params.append('display', 'popup');
    }
    if (platform === 'twitter') {
      // Add PKCE parameters for Twitter OAuth 2.0
      params.append('code_challenge', codeChallenge);
      params.append('code_challenge_method', 'S256');
    }
    // Google only issues a refresh token when offline access is asked for explicitly, and
    // only re-issues one when consent is forced — without both, a Google-backed account
    // (YouTube or Business Profile) dies an hour after connecting.
    if (platform === 'youtube' || platform === 'google_business') {
      params.append('access_type', 'offline');
      params.append('prompt', 'consent');
    }

    const fullUrl = `${config.authUrl}?${params.toString()}`;
    console.log('[OAuth Debug] Generated URL:', fullUrl);
    console.log('[OAuth Debug] Client ID in URL:', config, platform, params);

    return fullUrl;
  }

  async handleOAuthCallback(
    platform: string,
    code: string,
    state: string,
    iss?: string,
  ): Promise<any> {
    // Bluesky uses AT Protocol OAuth (PAR + PKCE + DPoP + opaque server-side state + iss check)
    if (platform === 'bluesky') {
      const oauthResult = await this.blueskyOAuth().handleCallback(code, state, iss);
      return this.connectViaAdapter(
        PlatformType.BLUESKY,
        {
          accessToken: oauthResult.accessToken,
          refreshToken: oauthResult.refreshToken,
          expiresAt: oauthResult.expiresAt,
          metadata: {
            did: oauthResult.did,
            handle: oauthResult.handle,
            serviceUrl: oauthResult.serviceUrl,
            authType: 'oauth',
            oauth: oauthResult.oauth,
          },
        },
        oauthResult.organizationId,
        oauthResult.clientId,
      );
    }

    // Decode state
    const stateData = this.readOAuthState(state);
    const { organizationId, userId, clientId, codeVerifier, linkedinMode } = stateData;
    console.log("=================================================")
    
    console.log({clientId})
    // Do NOT default clientId to organizationId to avoid FK violations
    const finalClientId = (clientId && clientId.trim()) ? clientId : undefined;

    // Exchange code for access token (platform-specific implementation)
    const tokenData = await this.exchangeCodeForToken(platform, code, codeVerifier, linkedinMode);

    // For Facebook, return pages list for user to select
    if (platform === 'facebook') {
      const pages = await this.getFacebookPages(tokenData.accessToken);

      // Store the user access token temporarily in state for page selection
      // In production, consider using Redis or session storage
      return {
        needsPageSelection: true,
        platform: 'facebook',
        pages,
        userAccessToken: tokenData.accessToken,
        organizationId,
        clientId,
        userId,
      };
    }

    // For Instagram with Instagram Login (New API - direct connection)
    if (platform === 'instagram') {
      const axios = require('axios');

      try {
        console.log('[Instagram] Fetching account info...');

        // Get Instagram account info using the versioned Instagram Graph API
        const igVersion = this.configService.get('INSTAGRAM_API_VERSION') || 'v23.0';
        const response = await axios.get(`https://graph.instagram.com/${igVersion}/me`, {
          params: {
            fields:
              'user_id,id,username,name,account_type,media_count,followers_count,follows_count,biography,profile_picture_url',
            access_token: tokenData.accessToken,
          },
        });

        const accountData = response.data;
        const igId = accountData.user_id || accountData.id || tokenData.userId;
        const followerCount =
          typeof accountData.followers_count === 'number'
            ? accountData.followers_count
            : Number(accountData.followers_count) || 0;
        console.log('[Instagram] Account info received:', {
          id: igId,
          username: accountData.username,
          followerCount,
        });

        // Directly save the account (no page selection with new API)
        const savedAccount = await this.connectInstagramAccount({
          accountId: String(igId),
          username: accountData.username,
          name: accountData.name || accountData.username,
          accessToken: tokenData.accessToken,
          tokenExpiresAt: tokenData.expiresAt,
          profileImage: accountData.profile_picture_url,
          followerCount,
          metadata: {
            username: accountData.username,
            accountType: accountData.account_type,
            mediaCount: accountData.media_count,
            followsCount: accountData.follows_count,
            biography: accountData.biography,
          },
        }, organizationId, finalClientId);

        console.log('[Instagram] Account saved successfully');

        return {
          needsPageSelection: false,
          platform: 'instagram',
          account: savedAccount,
          success: true,
        };
      } catch (error) {
        const igErr = error.response?.data?.error;
        console.error('[Instagram] Error fetching/saving account:', error.response?.data || error.message);
        const isUnsupportedGet = igErr?.code === 100 && /unsupported request/i.test(igErr?.message || '');
        const message = isUnsupportedGet
          ? 'Instagram rejected the profile lookup (code 100). Make sure the Instagram account you logged in with is a Professional (Business or Creator) account — Personal Instagram accounts are not supported by the Instagram API.'
          : igErr?.message || error.message;
        throw new BadRequestException(`Failed to connect Instagram account: ${message}`);
      }
    }

    // For LinkedIn, return personal profile and organizations for user to select
    if (platform === 'linkedin') {
      const linkedinAccounts = await this.getLinkedInAccountsAndPages(
        tokenData.accessToken,
        linkedinMode,
      );

      return {
        needsPageSelection: true,
        platform: 'linkedin',
        accounts: linkedinAccounts,
        userAccessToken: tokenData.accessToken,
        linkedinMode: linkedinMode || 'personal',
        organizationId,
        clientId,
        userId,
      };
    }

    // Adapter-backed platforms build their own account payload: the adapter knows which
    // extra resources publishing will need later (a Pinterest board, the Google Business
    // location, the Mastodon instance) and returns them as metadata.
    if (this.usesAdapterConnect(platform)) {
      return this.connectViaAdapter(
        platform as PlatformType,
        {
          accessToken: tokenData.accessToken,
          refreshToken: tokenData.refreshToken,
          expiresAt: tokenData.expiresAt,
          metadata: tokenData.metadata,
        },
        organizationId,
        finalClientId,
      );
    }

    // For other platforms, proceed as normal
    const accountInfo = await this.getAccountInfo(platform, tokenData.accessToken);

    // Check if account already exists
    const existingAccount = await this.socialAccountRepository.findOne({
      where: {
        organizationId,
        platform: platform as PlatformType,
        accountId: accountInfo.id,
        clientId: clientId,
      },
    });

    if (existingAccount) {  
      existingAccount.accessToken = tokenData.accessToken;
      existingAccount.refreshToken = tokenData.refreshToken;
      existingAccount.tokenExpiresAt = tokenData.expiresAt;
      existingAccount.accountName = accountInfo.name || accountInfo.username;
      existingAccount.isActive = true;
      existingAccount.lastSyncedAt = new Date();
      existingAccount.followerCount = accountInfo.followerCount || existingAccount.followerCount;
      existingAccount.profileImageUrl = accountInfo.profileImage || existingAccount.profileImageUrl;
      existingAccount.metadata = { ...(existingAccount.metadata || {}), ...accountInfo };
      // Ensure FK columns are populated
      if (!existingAccount.organization) {
        existingAccount.organization = { id: organizationId } as any;
      }
      if (!existingAccount.clientId && clientId) {
        existingAccount.clientId = clientId;
      }
      if (!existingAccount.client && clientId) {
        existingAccount.client = { id: clientId } as any;
      }

      return this.socialAccountRepository.save(existingAccount);
    }
    const account = this.socialAccountRepository.create({
      organizationId,
      clientId: clientId,
      // Set relations so organization_id and client_id are populated
      organization: { id: organizationId } as any,
      ...(clientId ? { client: { id: clientId } as any } : {}),
      platform: platform as PlatformType,
      accountName: accountInfo.name || accountInfo.username,
      accountId: accountInfo.id,
      accessToken: tokenData.accessToken,
      refreshToken: tokenData.refreshToken,
      tokenExpiresAt: tokenData.expiresAt,
      followerCount: accountInfo.followerCount || 0,
      isActive: true,
      profileImageUrl: accountInfo.profileImage,
      metadata: accountInfo,
      lastSyncedAt: new Date(),
    });
    

const savedAccount = await this.socialAccountRepository.save(account);
console.log(`[OAuth] Successfully saved ${platform} account:`, savedAccount.id);
return savedAccount;
}

  async getFacebookPages(userAccessToken: string): Promise<any[]> {
    const axios = require('axios');

    try {
      console.log('[getFacebookPages] Fetching pages from Facebook API...');

      const response = await axios.get(
        `https://graph.facebook.com/v18.0/me/accounts`,
        {
          params: {
            access_token: userAccessToken,
            fields: 'id,name,access_token,picture,fan_count,category',
          },
        }
      );

      console.log('[getFacebookPages] Facebook API response:', JSON.stringify(response.data, null, 2));

      if (!response.data.data || response.data.data.length === 0) {
        console.error('[getFacebookPages] No pages found in response');
        // Try to get user info to debug
        try {
          const userInfo = await axios.get('https://graph.facebook.com/v18.0/me', {
            params: {
              access_token: userAccessToken,
              fields: 'id,name,email',
            },
          });
          console.log('[getFacebookPages] User info:', userInfo.data);
        } catch (userError) {
          console.error('[getFacebookPages] User info error:', userError.response?.data);
        }
      }

      const pages = response.data.data.map((page: any) => {
        console.log(`[getFacebookPages] Processing page ${page.name}:`, {
          id: page.id,
          has_access_token: !!page.access_token,
          access_token_preview: page.access_token ? `${page.access_token.substring(0, 20)}...` : 'MISSING'
        });

        return {
          id: page.id,
          name: page.name,
          access_token: page.access_token,  // Use snake_case to match controller expectations
          profileImage: page.picture?.data?.url,
          followerCount: page.fan_count || 0,
          category: page.category,
        };
      });

      console.log(`[getFacebookPages] Returning ${pages.length} pages`);
      return pages;
    } catch (error) {
      throw new BadRequestException(`Failed to fetch Facebook pages: ${error.response?.data?.error?.message || getErrorMessage(error)}`);
    }
  }

  async getInstagramAccounts(userAccessToken: string): Promise<any[]> {
    const axios = require('axios');
    try {
      // First, get all Facebook Pages
      console.log(`[getInstagramAccounts] Fetching Facebook Pages first...`);
      const pagesResponse = await axios.get(
        `https://graph.facebook.com/v18.0/me/accounts`,
        {
          params: {
            access_token: userAccessToken,
            fields: 'id,name,access_token',
          },
        }
      );

      const pages = pagesResponse.data.data || [];
      console.log(`[getInstagramAccounts] Found ${pages.length} Facebook Pages`);

      const instagramAccounts = [];

      // For each page, check if it has a connected Instagram Business account
      for (const page of pages) {
        try {
          const igResponse = await axios.get(
            `https://graph.facebook.com/v18.0/${page.id}`,
            {
              params: {
                access_token: page.access_token,
                fields: 'instagram_business_account{id,username,name,profile_picture_url,followers_count}',
              },
            }
          );

          if (igResponse.data.instagram_business_account) {
            const igAccount = igResponse.data.instagram_business_account;
            console.log(`[getInstagramAccounts] Found Instagram account: ${igAccount.username}`);

            instagramAccounts.push({
              id: igAccount.id,
              username: igAccount.username,
              name: igAccount.name || igAccount.username,
              accessToken: page.access_token, // Use the page access token
              profileImage: igAccount.profile_picture_url,
              followerCount: igAccount.followers_count || 0,
              connectedPageId: page.id,
              connectedPageName: page.name,
            });
          } else {
            console.log(`[getInstagramAccounts] No Instagram account linked to page: ${page.name}`);
          }
        } catch (pageError) {
          console.error(`[getInstagramAccounts] Error checking page ${page.name}:`, pageError.response?.data || getErrorMessage(pageError));
        }
      }

      return instagramAccounts;
    } catch (error) {
      throw new BadRequestException(`Failed to fetch Instagram accounts: ${error.response?.data?.error?.message || getErrorMessage(error)}`);
    }
  }

  async getLinkedInAccountsAndPages(
    accessToken: string,
    linkedinMode: 'personal' | 'community' = 'personal',
  ): Promise<any> {
    const axios = require('axios');

    const accounts = [];

    try {
      // Community Management API apps do not have OpenID Connect ("userinfo"), so
      // keep personal-profile lookup isolated from organizationAcls below.
      try {
        const profileResponse = await axios.get('https://api.linkedin.com/v2/userinfo', {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
          },
        });

        let followerCount = 0;
        try {
          const personUrn = `urn:li:person:${profileResponse.data.sub}`;
          const followersResponse = await axios.get(`https://api.linkedin.com/v2/networkSizes/${personUrn}`, {
            params: {
              edgeType: 'CompanyFollowedByMember',
            },
            headers: {
              'Authorization': `Bearer ${accessToken}`,
              'X-Restli-Protocol-Version': '2.0.0',
            },
          });
          followerCount = followersResponse.data.firstDegreeSize || 0;
        } catch {
          console.log('[getLinkedInAccountsAndPages] Could not fetch follower count, using 0');
        }

        accounts.push({
          accountType: 'personal',
          accountId: profileResponse.data.sub,
          name: profileResponse.data.name,
          username: profileResponse.data.email?.split('@')[0] || profileResponse.data.name,
          profileImage: profileResponse.data.picture,
          followerCount: followerCount,
          accessToken: accessToken,
          linkedinApp: linkedinMode,
        });
      } catch {
        console.log('[getLinkedInAccountsAndPages] /v2/userinfo unavailable for this token; checking organizationAcls');
      }

      try {
        const orgsResponse = await axios.get('https://api.linkedin.com/v2/organizationAcls', {
          params: {
            q: 'roleAssignee',
            role: 'ADMINISTRATOR',
            state: 'APPROVED',
          },
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'X-Restli-Protocol-Version': '2.0.0',
            'LinkedIn-Version': this.linkedinApiVersion(),
          },
        });

        if (orgsResponse.data.elements && orgsResponse.data.elements.length > 0) {
          for (const element of orgsResponse.data.elements) {
            try {
              const orgUrn = element.organization;
              const orgId = orgUrn.replace('urn:li:organization:', '');

              const orgDetailsResponse = await axios.get(`https://api.linkedin.com/v2/organizations/${orgId}`, {
                headers: {
                  'Authorization': `Bearer ${accessToken}`,
                  'X-Restli-Protocol-Version': '2.0.0',
                  'LinkedIn-Version': this.linkedinApiVersion(),
                },
              });

              const org = orgDetailsResponse.data;

              accounts.push({
                accountType: 'organization',
                accountId: orgId,
                name: org.localizedName,
                username: org.vanityName || org.localizedName,
                profileImage: org.logoV2?.original || org.logoV2?.['cropped']?.original,
                followerCount: 0,
                accessToken: accessToken,
                linkedinApp: linkedinMode,
              });
            } catch (orgDetailError) {
              console.error(`[getLinkedInAccountsAndPages] Error fetching org details:`, orgDetailError.response?.data || getErrorMessage(orgDetailError));
            }
          }
        } else {
          console.log(`[getLinkedInAccountsAndPages] No organizations found with admin access`);
        }
      } catch (orgError) {
        console.warn(`[getLinkedInAccountsAndPages] This may be due to missing permissions or no admin access to organizations`);
        // Continue even if org fetch fails - user still has personal profile
      }

      return accounts;
    } catch (error) {

      // Handle rate limit errors specifically
      if (error.response?.status === 429) {
        throw new BadRequestException('LinkedIn API rate limit exceeded. Please wait a few minutes before trying again.');
      }

      // Provide more specific error message
      const errorMessage = error.response?.data?.error_description ||
                          error.response?.data?.message ||
                          error.response?.data?.error ||
                          getErrorMessage(error);
      throw new BadRequestException(`Failed to fetch LinkedIn accounts: ${errorMessage}`);
    }
  }

  /**
   * Facebook's login lets the person untick Pages ("Choose the Pages"), and it keeps
   * the last choice ticked next time. A Page left out still comes back with a token,
   * but that token has no Page permissions: every post and reply then fails with
   * code 190. Check it here, so the connection fails now with the fix in words.
   */
  private async assertFacebookPageGranted(pageId: string, pageName: string, pageToken: string): Promise<void> {
    const appId = this.configService.get<string>('FACEBOOK_APP_ID');
    const appSecret = this.configService.get<string>('FACEBOOK_APP_SECRET');
    if (!appId || !appSecret || !pageToken) return;
    let info: any;
    try {
      const res = await axios.get('https://graph.facebook.com/v18.0/debug_token', {
        params: { input_token: pageToken, access_token: `${appId}|${appSecret}` },
        timeout: 15_000,
      });
      info = res.data?.data;
    } catch (error) {
      // Facebook being unreachable is no reason to refuse the connection.
      this.logger.warn(`[Connect] Could not check Page token for ${pageId}: ${getErrorMessage(error)}`);
      return;
    }
    if (!info) return;
    const granted = (info.granular_scopes || []) as { scope: string; target_ids?: string[] }[];
    const pageScopes = granted.filter((g) => g.scope.startsWith('pages_'));
    const notForThisPage =
      pageScopes.length > 0 && pageScopes.every((g) => Array.isArray(g.target_ids) && !g.target_ids.includes(pageId));
    if (info.is_valid === false || notForThisPage) {
      throw new BadRequestException(
        `Facebook did not give Soocify access to the Page "${pageName}". Connect again and, on Facebook's screen, click "Edit access" and tick "${pageName}" with all permissions on. ` +
          `If that option is missing: Facebook → Settings & privacy → Settings → Business integrations → Soocify → View and edit, add the Page, then connect again.`,
      );
    }
  }

  async connectFacebookPage(
    pageData: {
      pageId: string;
      pageName: string;
      pageAccessToken: string;
      userAccessToken?: string;
      profileImage?: string;
      followerCount?: number;
    },
    organizationId: string,
    clientId?: string,
  ): Promise<SocialAccount> {
    // Do NOT default clientId to organizationId to avoid FK violations
    await this.assertFacebookPageGranted(pageData.pageId, pageData.pageName, pageData.pageAccessToken);
    const finalClientId = (clientId && clientId.trim()) ? clientId : undefined;
    const existingAccount = await this.socialAccountRepository.findOne({
      where: {
        organizationId,
        platform: PlatformType.FACEBOOK,
        accountId: pageData.pageId,
      },
    });

    if (existingAccount) {
      existingAccount.accessToken = pageData.pageAccessToken;
      existingAccount.accountName = pageData.pageName;
      existingAccount.isActive = true;
      existingAccount.needsReconnect = false;
      existingAccount.reconnectReason = null;
      existingAccount.reconnectSince = null;
      existingAccount.lastSyncedAt = new Date();
      existingAccount.followerCount = pageData.followerCount || existingAccount.followerCount;
      existingAccount.profileImageUrl = pageData.profileImage || existingAccount.profileImageUrl;
      if (pageData.userAccessToken) {
        existingAccount.metadata = {
          ...(existingAccount.metadata || {}),
          userAccessToken: pageData.userAccessToken,
        };
      }
      const updated = await this.socialAccountRepository.save(existingAccount);
      await this.subscribePageToWebhooks(pageData.pageId, pageData.pageAccessToken);
      return updated;
    }

    const account = this.socialAccountRepository.create({
      organizationId,
      clientId: finalClientId,
      organization: { id: organizationId } as any,
      ...(finalClientId ? { client: { id: finalClientId } as any } : {}),
      platform: PlatformType.FACEBOOK,
      accountName: pageData.pageName,
      accountId: pageData.pageId,
      accessToken: pageData.pageAccessToken,
      followerCount: pageData.followerCount || 0,
      isActive: true,
      profileImageUrl: pageData.profileImage,
      lastSyncedAt: new Date(),
      ...(pageData.userAccessToken
        ? { metadata: { userAccessToken: pageData.userAccessToken } }
        : {}),
    });

    console.log(`[Service] Created entity:`, {
      organizationId: account.organizationId,
      platform: account.platform,
      accountName: account.accountName,
      accountId: account.accountId,
      hasAccessToken: !!account.accessToken,
      followerCount: account.followerCount,
      isActive: account.isActive,
    });

    console.log(`[Service] Saving to database...`);
    try {
      const savedAccount = await this.socialAccountRepository.save(account);
      console.log(`[Service] ✅ SAVE SUCCESS!`);
      console.log(`[Service] Saved account details:`, {
        id: savedAccount.id,
        organizationId: savedAccount.organizationId,
        platform: savedAccount.platform,
        accountName: savedAccount.accountName,
        accountId: savedAccount.accountId,
        hasAccessToken: !!savedAccount.accessToken,
        isActive: savedAccount.isActive,
      });
      console.log(`[Service] ========== CREATE COMPLETE ==========\n`);
      await this.subscribePageToWebhooks(pageData.pageId, pageData.pageAccessToken);
      return savedAccount;
    } catch (error) {
      console.error(`[Service] ❌ SAVE FAILED!`);
      console.error(`[Service] Error:`, error);
      console.error(`[Service] Error message:`, getErrorMessage(error));
      console.error(`[Service] Error stack:`, error.stack);
      console.log(`[Service] ========== CREATE FAILED ==========\n`);
      throw error;
    }
  }

  /**
   * Subscribe a newly connected Facebook Page to app webhooks (`pages_manage_metadata`)
   * so incoming comments, mentions, and Messenger messages arrive in the Inbox.
   */
  private async subscribePageToWebhooks(pageId: string, pageAccessToken: string): Promise<void> {
    try {
      await axios.post(
        `https://graph.facebook.com/v18.0/${pageId}/subscribed_apps`,
        null,
        {
          params: {
            subscribed_fields: 'feed,messages,messaging_postbacks,mention',
            access_token: pageAccessToken,
          },
        },
      );
      this.logger.log(`[Facebook] Subscribed Page ${pageId} to app webhooks`);
    } catch (error: any) {
      this.logger.warn(
        `[Facebook] Failed to subscribe Page ${pageId} to webhooks: ${error?.response?.data?.error?.message || getErrorMessage(error)}`,
      );
    }
  }

  /**
   * Subscribe an Instagram Login account to app webhooks (`comments,messages,mentions`)
   * so real-time DMs and comments arrive without waiting for the polling cron.
   */
  private async subscribeInstagramToWebhooks(accessToken: string, accountId?: string): Promise<void> {
    try {
      await axios.post(
        'https://graph.instagram.com/v23.0/me/subscribed_apps',
        null,
        {
          params: {
            subscribed_fields: 'comments,messages,mentions',
            access_token: accessToken,
          },
        },
      );
      this.logger.log(`[Instagram] Subscribed account ${accountId || 'me'} to app webhooks`);
    } catch (error: any) {
      this.logger.warn(
        `[Instagram] Failed to subscribe account ${accountId || 'me'} to webhooks: ${error?.response?.data?.error?.message || getErrorMessage(error)}`,
      );
    }
  }

  /**
   * Instagram accounts reachable through a connected Facebook Page.
   *
   * The other route to Instagram. Instagram Login is simpler and is the default, but
   * it is served a narrower API: direct messages come back empty and insights are
   * limited. An account connected through its Page carries the Page's token, which
   * is what Meta actually serves those on.
   */
  async listInstagramAccountsViaFacebook(organizationId: string) {
    const axios = require('axios');

    const pages = await this.socialAccountRepository.find({
      where: { organizationId, platform: PlatformType.FACEBOOK, isActive: true },
    });

    const results: Array<{
      pageId: string;
      pageName: string;
      instagramId: string;
      username: string;
      profileImage?: string;
      followerCount?: number;
    }> = [];

    for (const page of pages) {
      try {
        const response = await axios.get(`https://graph.facebook.com/v18.0/${page.accountId}`, {
          params: {
            fields:
              'instagram_business_account{id,username,profile_picture_url,followers_count}',
            access_token: page.accessToken,
          },
        });

        const linked = response.data?.instagram_business_account;
        if (!linked?.id) continue;

        results.push({
          pageId: page.accountId,
          pageName: page.accountName,
          instagramId: linked.id,
          username: linked.username,
          profileImage: linked.profile_picture_url,
          followerCount: linked.followers_count,
        });
      } catch (error) {
        this.logger.warn(
          `[Instagram via Facebook] Page ${page.accountId}: ${getErrorMessage(error)}`,
        );
      }
    }

    return results;
  }

  /**
   * Connect one of those, storing the Page's token against the Instagram account.
   *
   * The token is the Page's on purpose — that is the credential Meta accepts for an
   * Instagram account's messages, comments and insights.
   */
  async connectInstagramViaFacebook(
    organizationId: string,
    pageId: string,
    clientId?: string,
  ): Promise<SocialAccount> {
    const page = await this.socialAccountRepository.findOne({
      where: { organizationId, platform: PlatformType.FACEBOOK, accountId: pageId },
    });
    if (!page) {
      throw new NotFoundException('That Facebook page is not connected');
    }

    const linked = (await this.listInstagramAccountsViaFacebook(organizationId)).find(
      (entry) => entry.pageId === pageId,
    );
    if (!linked) {
      throw new BadRequestException(
        'That page has no Instagram professional account linked to it',
      );
    }

    const existing = await this.socialAccountRepository.findOne({
      where: { organizationId, platform: PlatformType.INSTAGRAM, accountId: linked.instagramId },
    });

    const finalClientId =
      clientId && clientId.trim() && clientId !== organizationId ? clientId : undefined;

    const account = existing || this.socialAccountRepository.create({
      organizationId,
      clientId: finalClientId,
      platform: PlatformType.INSTAGRAM,
      accountId: linked.instagramId,
    });

    account.accountName = linked.username;
    account.accessToken = page.accessToken;
    account.tokenExpiresAt = page.tokenExpiresAt;
    account.profileImageUrl = linked.profileImage || account.profileImageUrl;
    account.followerCount = linked.followerCount ?? account.followerCount;
    account.isActive = true;
    account.metadata = {
      ...(account.metadata || {}),
      // Which route this account was connected by, so the adapters know which host
      // to call: graph.facebook.com for a Page connection, graph.instagram.com for
      // an Instagram Login one.
      connectedVia: 'facebook_page',
      facebookPageId: pageId,
    };

    const saved = await this.socialAccountRepository.save(account);

    // Populate existing posts up to the plan's retention window right away.
    await this.syncPlatformPosts(saved.id, saved.organizationId, 365).catch((err) => {
      this.logger.warn(
        `[Connect] Initial post sync failed for ${saved.platform} account ${saved.id}: ${getErrorMessage(err)}`,
      );
    });

    return saved;
  }

  async connectInstagramAccount(
    accountData: {
      accountId: string;
      username: string;
      name: string;
      accessToken: string;
      tokenExpiresAt?: Date;
      profileImage?: string;
      followerCount?: number;
      metadata?: Record<string, any>;
    },
    organizationId: string,
    clientId?: string,
  ): Promise<SocialAccount> {
    // client_id is a real FK into clients, so it stays unset when the account is
    // not tied to a client. Defaulting it to organizationId violates that FK.
    const finalClientId =
      clientId && clientId.trim() && clientId !== organizationId ? clientId : undefined;
    console.log(`\n[Service] ========== CONNECT INSTAGRAM ACCOUNT ==========`);
    console.log(`[Service] Account Data:`, {
      accountId: accountData.accountId,
      username: accountData.username,
      name: accountData.name,
      hasAccessToken: !!accountData.accessToken,
      profileImage: accountData.profileImage,
      followerCount: accountData.followerCount,
    });
    console.log(`[Service] OrganizationId: ${organizationId}`);

    // Check if account already exists
    console.log(`[Service] Checking if Instagram account already exists...`);
    const existingAccount = await this.socialAccountRepository.findOne({
      where: {
        organizationId,
        platform: PlatformType.INSTAGRAM,
        accountId: accountData.accountId,
      },
    });

    if (existingAccount) {
      // Update existing account
      console.log(`[Service] Found existing Instagram account, updating...`);
      console.log(`[Service] Existing account ID: ${existingAccount.id}`);

      existingAccount.accessToken = accountData.accessToken;
      if (accountData.tokenExpiresAt) {
        existingAccount.tokenExpiresAt = accountData.tokenExpiresAt;
      }
      existingAccount.accountName = accountData.name || accountData.username;
      existingAccount.isActive = true;
      existingAccount.lastSyncedAt = new Date();
      existingAccount.followerCount = accountData.followerCount ?? existingAccount.followerCount;
      existingAccount.profileImageUrl = accountData.profileImage || existingAccount.profileImageUrl;
      if (accountData.metadata) {
        existingAccount.metadata = { ...(existingAccount.metadata || {}), ...accountData.metadata };
      }

      console.log(`[Service] Saving updated account...`);
      const updated = await this.socialAccountRepository.save(existingAccount);
      console.log(`[Service] Updated successfully! ID: ${updated.id}`);
      console.log(`[Service] ========== UPDATE COMPLETE ==========\n`);
      await this.subscribeInstagramToWebhooks(accountData.accessToken, accountData.accountId);
      await this.syncPlatformPosts(updated.id, updated.organizationId, 365).catch((err) => {
        this.logger.warn(
          `[Connect] Initial post sync failed for ${updated.platform} account ${updated.id}: ${getErrorMessage(err)}`,
        );
      });
      return updated;
    }

    // Create new Instagram account
    console.log(`[Service] No existing Instagram account found, creating new account...`);
    const account = this.socialAccountRepository.create({
      organizationId,
      clientId: finalClientId,
      organization: { id: organizationId } as any,
      ...(finalClientId ? { client: { id: finalClientId } as any } : {}),
      platform: PlatformType.INSTAGRAM,
      accountName: accountData.name || accountData.username,
      accountId: accountData.accountId,
      accessToken: accountData.accessToken,
      ...(accountData.tokenExpiresAt ? { tokenExpiresAt: accountData.tokenExpiresAt } : {}),
      followerCount: accountData.followerCount ?? 0,
      isActive: true,
      profileImageUrl: accountData.profileImage,
      metadata: accountData.metadata,
      lastSyncedAt: new Date(),
    });

    console.log(`[Service] Created entity:`, {
      organizationId: account.organizationId,
      platform: account.platform,
      accountName: account.accountName,
      accountId: account.accountId,
      hasAccessToken: !!account.accessToken,
      followerCount: account.followerCount,
      isActive: account.isActive,
    });

    console.log(`[Service] Saving to database...`);
    try {
      const savedAccount = await this.socialAccountRepository.save(account);
      console.log(`[Service] ✅ SAVE SUCCESS!`);
      console.log(`[Service] Saved account details:`, {
        id: savedAccount.id,
        organizationId: savedAccount.organizationId,
        platform: savedAccount.platform,
        accountName: savedAccount.accountName,
        accountId: savedAccount.accountId,
        hasAccessToken: !!savedAccount.accessToken,
        isActive: savedAccount.isActive,
      });
      console.log(`[Service] ========== CREATE COMPLETE ==========\n`);
      await this.subscribeInstagramToWebhooks(accountData.accessToken, accountData.accountId);
      await this.syncPlatformPosts(savedAccount.id, savedAccount.organizationId, 365).catch((err) => {
        this.logger.warn(
          `[Connect] Initial post sync failed for ${savedAccount.platform} account ${savedAccount.id}: ${getErrorMessage(err)}`,
        );
      });
      return savedAccount;
    } catch (error) {
      console.error(`[Service] ❌ SAVE FAILED!`);
      console.error(`[Service] Error:`, error);
      console.error(`[Service] Error message:`, getErrorMessage(error));
      console.error(`[Service] Error stack:`, error.stack);
      console.log(`[Service] ========== CREATE FAILED ==========\n`);
      throw error;
    }
  }

  async connectLinkedInAccount(
    accountData: {
      accountId: string;
      accountType: string; // 'personal' or 'organization'
      name: string;
      username: string;
      accessToken: string;
      profileImage?: string;
      followerCount?: number;
      linkedinApp?: string;
    },
    organizationId: string,
    clientId?: string,
  ): Promise<SocialAccount> {
    // For company/agency owner accounts, clientId should be null
    // Only use clientId if it's explicitly provided and valid
    const finalClientId = (clientId && clientId.trim() && clientId !== organizationId) ? clientId : null;
    console.log(`\n[Service] ========== CONNECT LINKEDIN ACCOUNT ==========`);
    console.log(`[Service] Account Data:`, {
      accountId: accountData.accountId,
      accountType: accountData.accountType,
      name: accountData.name,
      username: accountData.username,
      hasAccessToken: !!accountData.accessToken,
      profileImage: accountData.profileImage,
      followerCount: accountData.followerCount,
    });
    console.log(`[Service] OrganizationId: ${organizationId}`);
    console.log(`[Service] ClientId (input): ${clientId}`);
    console.log(`[Service] ClientId (final): ${finalClientId}`);

    // Check if account already exists
    console.log(`[Service] Checking if LinkedIn account already exists...`);
    const existingAccount = await this.socialAccountRepository.findOne({
      where: {
        organizationId,
        platform: PlatformType.LINKEDIN,
        accountId: accountData.accountId,
      },
    });

    if (existingAccount) {
      // Update existing account
      console.log(`[Service] Found existing LinkedIn account, updating...`);
      console.log(`[Service] Existing account ID: ${existingAccount.id}`);

      existingAccount.accessToken = accountData.accessToken;
      existingAccount.accountName = accountData.name;
      existingAccount.isActive = true;
      existingAccount.lastSyncedAt = new Date();
      existingAccount.followerCount = accountData.followerCount || existingAccount.followerCount;
      existingAccount.profileImageUrl = accountData.profileImage || existingAccount.profileImageUrl;
      existingAccount.metadata = {
        ...(existingAccount.metadata || {}),
        accountType: accountData.accountType,
        linkedinApp: accountData.linkedinApp || (existingAccount.metadata as any)?.linkedinApp || 'personal',
      };

      console.log(`[Service] Saving updated account...`);
      const updated = await this.socialAccountRepository.save(existingAccount);
      console.log(`[Service] Updated successfully! ID: ${updated.id}`);
      console.log(`[Service] ========== UPDATE COMPLETE ==========\n`);
      await this.subscribeInstagramToWebhooks(accountData.accessToken, accountData.accountId);
      return updated;
    }

    // Create new LinkedIn account
    console.log(`[Service] No existing LinkedIn account found, creating new account...`);
    const account = this.socialAccountRepository.create({
      organizationId,
      clientId: finalClientId || undefined,
      platform: PlatformType.LINKEDIN,
      accountName: accountData.name,
      accountId: accountData.accountId,
      accessToken: accountData.accessToken,
      followerCount: accountData.followerCount || 0,
      isActive: true,
      profileImageUrl: accountData.profileImage,
      lastSyncedAt: new Date(),
      metadata: {
        accountType: accountData.accountType,
        username: accountData.username,
        linkedinApp: accountData.linkedinApp || (accountData.accountType === 'organization' ? 'community' : 'personal'),
      },
    });

    console.log(`[Service] Created entity:`, {
      organizationId: account.organizationId,
      platform: account.platform,
      accountName: account.accountName,
      accountId: account.accountId,
      accountType: accountData.accountType,
      hasAccessToken: !!account.accessToken,
      followerCount: account.followerCount,
      isActive: account.isActive,
    });

    console.log(`[Service] Saving to database...`);
    try {
      const savedAccount = await this.socialAccountRepository.save(account);
      console.log(`[Service] ✅ SAVE SUCCESS!`);
      console.log(`[Service] Saved account details:`, {
        id: savedAccount.id,
        organizationId: savedAccount.organizationId,
        platform: savedAccount.platform,
        accountName: savedAccount.accountName,
        accountId: savedAccount.accountId,
        hasAccessToken: !!savedAccount.accessToken,
        isActive: savedAccount.isActive,
      });
      console.log(`[Service] ========== CREATE COMPLETE ==========\n`);
      await this.subscribeInstagramToWebhooks(accountData.accessToken, accountData.accountId);
      return savedAccount;
    } catch (error) {
      console.error(`[Service] ❌ SAVE FAILED!`);
      console.error(`[Service] Error:`, error);
      console.error(`[Service] Error message:`, getErrorMessage(error));
      console.error(`[Service] Error stack:`, error.stack);
      console.log(`[Service] ========== CREATE FAILED ==========\n`);
      throw error;
    }
  }

  async createAccount(
    platform: string,
    accountData: {
      accountName: string;
      accountId: string;
      accessToken?: string;
      refreshToken?: string;
    },
    organizationId: string,
  ): Promise<SocialAccount> {
    // Simple create without validation - allows manual entry
    const account = this.socialAccountRepository.create({
      organizationId,
      platform: platform as PlatformType,
      accountName: accountData.accountName,
      accountId: accountData.accountId,
      accessToken: accountData.accessToken || '',
      refreshToken: accountData.refreshToken,
      followerCount: 0,
      isActive: true,
      lastSyncedAt: new Date(),
    });

    const saved = await this.socialAccountRepository.save(account);

    // Populate existing posts up to the plan's retention window right away.
    await this.syncPlatformPosts(saved.id, saved.organizationId, 365).catch((err) => {
      this.logger.warn(
        `[Connect] Initial post sync failed for ${saved.platform} account ${saved.id}: ${getErrorMessage(err)}`,
      );
    });

    return saved;
  }

  async manualConnect(
    platform: string,
    connectDto: ConnectAccountDto,
    organizationId: string,
    clientId?: string,
  ): Promise<SocialAccount> {
    const { accessToken, refreshToken, accountName, accountId, additionalData } = connectDto;
    const targetClientId = clientId || connectDto.clientId;

    // Adapter-backed platforms resolve the account themselves — Bluesky trades a handle
    // and app password for a session and has no token to paste at all.
    if (this.usesAdapterConnect(platform)) {
      return this.connectViaAdapter(
        platform as PlatformType,
        {
          accessToken,
          refreshToken,
          accountId,
          accountName,
          metadata: additionalData,
        },
        organizationId,
        targetClientId,
      );
    }

    if (!accessToken) {
      throw new BadRequestException(`An access token is required to connect ${platform} manually`);
    }

    // Validate token by making a test API call
    const accountInfo = await this.getAccountInfo(platform, accessToken, accountId);

    // Check if account already exists
    const existingAccount = await this.socialAccountRepository.findOne({
      where: {
        organizationId,
        platform: platform as PlatformType,
        accountId: accountId || accountInfo.id,
      },
    });

    if (existingAccount) {
      // Update existing account
      existingAccount.accessToken = accessToken;
      existingAccount.refreshToken = refreshToken || undefined;
      existingAccount.isActive = true;
      existingAccount.lastSyncedAt = new Date();

      return this.socialAccountRepository.save(existingAccount);
    }

    // Create new account
    const account = this.socialAccountRepository.create({
      organizationId,
      platform: platform as PlatformType,
      accountName: accountName || accountInfo.name || accountInfo.username,
      accountId: accountId || accountInfo.id,
      accessToken,
      refreshToken,
      followerCount: accountInfo.followerCount || 0,
      isActive: true,
      profileImageUrl: accountInfo.profileImage,
      metadata: { ...accountInfo, ...additionalData },
    });

    const saved = await this.socialAccountRepository.save(account);

    // Populate existing posts up to the plan's retention window right away.
    await this.syncPlatformPosts(saved.id, saved.organizationId, 365).catch((err) => {
      this.logger.warn(
        `[Connect] Initial post sync failed for ${saved.platform} account ${saved.id}: ${getErrorMessage(err)}`,
      );
    });

    return saved;
  }

  /**
   * Connect a Bluesky account from a handle and app password (manual setup fallback).
   *
   * Quick Connect uses AT Protocol OAuth (`getOAuthUrl('bluesky')` + callback). App passwords
   * remain supported for users who prefer manual setup or self-hosted PDS workflows.
   */
  async connectBluesky(
    connectDto: ConnectBlueskyDto,
    organizationId: string,
    clientId?: string,
  ): Promise<SocialAccount> {
    return this.connectViaAdapter(
      PlatformType.BLUESKY,
      {
        accountName: connectDto.identifier,
        metadata: {
          identifier: connectDto.identifier,
          appPassword: connectDto.appPassword,
          serviceUrl: connectDto.serviceUrl,
        },
      },
      organizationId,
      clientId || connectDto.clientId,
    );
  }

  /**
   * Connect a WhatsApp Business number.
   *
   * There is no redirect to send the user through: the Cloud API works off a
   * phone number ID and a token that can act for it, which come from Embedded
   * Signup or from a system user in Business Manager. The adapter reads the
   * number back so the account is labelled with something recognisable rather
   * than an opaque id.
   */
  async connectWhatsApp(
    connectDto: ConnectWhatsAppDto,
    organizationId: string,
    clientId?: string,
  ): Promise<SocialAccount> {
    return this.connectViaAdapter(
      PlatformType.WHATSAPP,
      {
        accessToken: connectDto.accessToken,
        accountId: connectDto.phoneNumberId,
        metadata: {
          phoneNumberId: connectDto.phoneNumberId,
          wabaId: connectDto.wabaId,
        },
      },
      organizationId,
      clientId || connectDto.clientId,
    );
  }

  /**
   * The settings the browser needs to open Meta's Embedded Signup popup, or null
   * when it is not set up (the screen then offers only the manual form).
   */
  whatsAppEmbeddedConfig(): { appId: string; configId: string; graphVersion: string } | null {
    const appId = this.configService.get<string>('FACEBOOK_APP_ID');
    const configId = this.configService.get<string>('WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID');
    if (!appId || !configId) return null;
    return { appId, configId, graphVersion: this.configService.get<string>('WHATSAPP_EMBEDDED_GRAPH_VERSION') || 'v25.0' };
  }

  /**
   * Finish Meta's Embedded Signup: the customer picked or created their business,
   * WhatsApp account and number in Meta's popup, which gave the browser a one-time
   * code and the two IDs. Here the code becomes a business token, Soocify subscribes
   * to the account's webhooks (so messages reach the inbox), the number is
   * registered for the Cloud API, and the account is saved like any other.
   *
   * The IDs come from the browser, so they are checked against the token: a number
   * the token cannot read is refused rather than saved.
   */
  async connectWhatsAppEmbedded(
    dto: { code: string; wabaId: string; phoneNumberId?: string; businessApp?: boolean },
    organizationId: string,
    clientId?: string,
  ): Promise<SocialAccount> {
    const config = this.whatsAppEmbeddedConfig();
    const appSecret = this.configService.get<string>('FACEBOOK_APP_SECRET');
    if (!config || !appSecret) {
      throw new BadRequestException('WhatsApp signup is not set up on this server yet. Use the manual form instead.');
    }
    const graph = `https://graph.facebook.com/${config.graphVersion}`;
    const metaError = (err: any) => err?.response?.data?.error?.message || getErrorMessage(err);

    let accessToken: string;
    try {
      const { data } = await axios.get(`${graph}/oauth/access_token`, {
        params: { client_id: config.appId, client_secret: appSecret, code: dto.code },
        timeout: 15000,
      });
      accessToken = data?.access_token;
    } catch (err) {
      throw new BadRequestException(`Meta did not accept the signup (${metaError(err)}). Please try connecting again.`);
    }
    if (!accessToken) throw new BadRequestException('Meta returned no access token. Please try connecting again.');
    const auth = { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 15000 };

    // The number must be readable with this token and belong to this account. The
    // Business app flow reports only the account, so its number is found here.
    let phoneNumberId = dto.phoneNumberId;
    try {
      const { data } = await axios.get(`${graph}/${dto.wabaId}/phone_numbers`, {
        ...auth,
        params: { fields: 'id,is_on_biz_app', limit: 200 },
      });
      const numbers: { id: string; is_on_biz_app?: boolean }[] = (data?.data || []).map((n: any) => ({
        id: String(n.id),
        is_on_biz_app: n.is_on_biz_app,
      }));
      if (phoneNumberId) {
        if (!numbers.some((n) => n.id === phoneNumberId)) {
          throw new BadRequestException('That phone number is not part of the WhatsApp account you signed up with.');
        }
      } else {
        const candidates = numbers.filter((n) => n.is_on_biz_app).length ? numbers.filter((n) => n.is_on_biz_app) : numbers;
        if (candidates.length !== 1) {
          throw new BadRequestException(
            candidates.length
              ? 'That WhatsApp account has several numbers. Please connect it with the manual form.'
              : 'Meta returned no phone number for that WhatsApp account.',
          );
        }
        phoneNumberId = candidates[0].id;
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException(`Could not read the WhatsApp account (${metaError(err)}).`);
    }

    try {
      await axios.post(`${graph}/${dto.wabaId}/subscribed_apps`, null, auth);
    } catch (err) {
      throw new BadRequestException(`Could not subscribe to the WhatsApp account's messages (${metaError(err)}).`);
    }

    const metadata: Record<string, any> = {
      phoneNumberId,
      wabaId: dto.wabaId,
      connectedVia: 'embedded_signup',
    };

    if (dto.businessApp) {
      // The number stays on the WhatsApp Business app, so it must NOT be registered
      // (that would take it off the phone). Instead Meta is asked, once, to send its
      // contacts and up to 180 days of chats; this is only possible within 24 hours of
      // signup and can never be repeated, so it happens now. Failures are logged and
      // kept with the account for Meta support, never fatal: messages from now on
      // arrive either way.
      metadata.businessApp = true;
      metadata.sync = {};
      for (const syncType of ['smb_app_state_sync', 'history']) {
        try {
          const { data } = await axios.post(
            `${graph}/${phoneNumberId}/smb_app_data`,
            { messaging_product: 'whatsapp', sync_type: syncType },
            auth,
          );
          metadata.sync[syncType] = { requestId: data?.request_id ?? null, at: new Date().toISOString() };
        } catch (err) {
          metadata.sync[syncType] = { error: metaError(err), at: new Date().toISOString() };
          this.logger.warn(`[WhatsApp] ${syncType} sync failed for ${phoneNumberId}: ${metaError(err)}`);
        }
      }
    } else {
      // Registering sets a two-step verification PIN. A number that is already
      // registered (reconnecting, or one moved from another provider) refuses; that
      // is fine, it already works with the Cloud API. The PIN is not kept: the
      // owner can change it any time in WhatsApp Manager.
      try {
        const pin = String(nodeCrypto.randomInt(0, 1_000_000)).padStart(6, '0');
        await axios.post(`${graph}/${phoneNumberId}/register`, { messaging_product: 'whatsapp', pin }, auth);
      } catch (err) {
        this.logger.warn(`[WhatsApp] Register skipped for ${phoneNumberId}: ${metaError(err)}`);
      }
    }

    return this.connectViaAdapter(
      PlatformType.WHATSAPP,
      { accessToken, accountId: phoneNumberId!, metadata },
      organizationId,
      clientId,
    );
  }

  /**
   * The WhatsApp Business Account behind a connected number, with a usable token.
   * Templates belong to the account (WABA), not the number.
   */
  private async whatsAppTemplateContext(id: string, organizationId: string) {
    const account = await this.getAccount(id, organizationId);
    if (account.platform !== PlatformType.WHATSAPP) {
      throw new BadRequestException('Message templates are only for WhatsApp accounts.');
    }
    const wabaId = account.metadata?.wabaId;
    if (!wabaId) {
      throw new BadRequestException(
        'This WhatsApp number was connected without its business account ID. Reconnect it with "Continue with Facebook" to manage templates.',
      );
    }
    const token = await (this.platformAdapterFactory.getAdapter(PlatformType.WHATSAPP) as any).ensureValidToken(account) as Promise<string>;
    const version = this.configService.get<string>('WHATSAPP_EMBEDDED_GRAPH_VERSION') || 'v25.0';
    return {
      url: `https://graph.facebook.com/${version}/${wabaId}/message_templates`,
      auth: { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 },
    };
  }

  private metaMessage(err: any): string {
    const e = err?.response?.data?.error;
    return e?.error_user_msg || e?.message || getErrorMessage(err);
  }

  async listWhatsAppTemplates(id: string, organizationId: string) {
    const { url, auth } = await this.whatsAppTemplateContext(id, organizationId);
    try {
      const { data } = await axios.get(url, {
        ...auth,
        params: { fields: 'id,name,status,category,language,components,rejected_reason', limit: 200 },
      });
      return (data?.data || []).map((t: any) => ({
        id: t.id,
        name: t.name,
        status: t.status,
        category: t.category,
        language: t.language,
        rejectedReason: t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : null,
        header: t.components?.find((c: any) => c.type === 'HEADER' && c.format === 'TEXT')?.text ?? null,
        body: t.components?.find((c: any) => c.type === 'BODY')?.text ?? '',
        footer: t.components?.find((c: any) => c.type === 'FOOTER')?.text ?? null,
      }));
    } catch (err) {
      throw new BadRequestException(`Could not load templates: ${this.metaMessage(err)}`);
    }
  }

  /** Sends a template to Meta for review; it starts as PENDING and Meta approves or rejects it. */
  async createWhatsAppTemplate(
    id: string,
    organizationId: string,
    dto: { name: string; language: string; category: string; header?: string; body: string; bodyExamples?: string[]; footer?: string },
  ) {
    const variables = new Set((dto.body.match(/\{\{\s*(\d+)\s*\}\}/g) || []).map((v) => v.replace(/\D/g, '')));
    const examples = (dto.bodyExamples || []).map((e) => e.trim()).filter(Boolean);
    if (variables.size && examples.length < variables.size) {
      throw new BadRequestException(`Add a sample value for each of the ${variables.size} variables in the message.`);
    }
    const components: any[] = [];
    if (dto.header?.trim()) components.push({ type: 'HEADER', format: 'TEXT', text: dto.header.trim() });
    components.push({
      type: 'BODY',
      text: dto.body,
      ...(variables.size ? { example: { body_text: [examples.slice(0, variables.size)] } } : {}),
    });
    if (dto.footer?.trim()) components.push({ type: 'FOOTER', text: dto.footer.trim() });

    const { url, auth } = await this.whatsAppTemplateContext(id, organizationId);
    try {
      const { data } = await axios.post(
        url,
        { name: dto.name, language: dto.language, category: dto.category, components },
        auth,
      );
      return { id: data?.id, status: data?.status ?? 'PENDING', category: data?.category ?? dto.category };
    } catch (err) {
      throw new BadRequestException(`Meta did not accept the template: ${this.metaMessage(err)}`);
    }
  }

  async deleteWhatsAppTemplate(id: string, organizationId: string, name: string) {
    if (!/^[a-z0-9_]{1,512}$/.test(name)) throw new BadRequestException('Invalid template name.');
    const { url, auth } = await this.whatsAppTemplateContext(id, organizationId);
    try {
      await axios.delete(url, { ...auth, params: { name } });
      return { deleted: true };
    } catch (err) {
      throw new BadRequestException(`Could not delete the template: ${this.metaMessage(err)}`);
    }
  }

  /** A Discord server whose bot install was just confirmed by Discord's OAuth exchange. */
  async connectDiscord(
    guildId: string,
    organizationId: string,
    clientId?: string,
    metadata: Record<string, any> = {},
  ): Promise<SocialAccount> {
    return this.connectViaAdapter(
      PlatformType.DISCORD,
      { accessToken: 'discord-bot', accountId: guildId, metadata } as any,
      organizationId,
      clientId,
    );
  }

  async refreshToken(id: string, organizationId: string): Promise<SocialAccount> {
    const account = await this.getAccount(id, organizationId);

    // Legacy App Password Bluesky accounts rebuild a session from the stored app password
    // and Mastodon tokens never expire; OAuth Bluesky and other OAuth platforms need a refresh token.
    const isSelfRenewing =
      account.platform === PlatformType.MASTODON ||
      (account.platform === PlatformType.BLUESKY && account.metadata?.authType !== 'oauth');
    if (!account.refreshToken && !isSelfRenewing) {
      throw new BadRequestException('No refresh token available for this account');
    }

    // Every platform's refresh lives in its adapter (and, beneath it, OAuthTokenService),
    // which persists rotated credentials atomically inside the per-account refresh lock.
    const newTokenData = await this.platformAdapterFactory
      .getAdapter(account.platform)
      .refreshToken(account);

    account.accessToken = newTokenData.accessToken;
    // Twitter, Pinterest and Bluesky rotate the refresh credential on every exchange —
    // dropping the new one here would invalidate the account on the next refresh.
    if (newTokenData.refreshToken) {
      account.refreshToken = newTokenData.refreshToken;
    }
    if (newTokenData.expiresAt) {
      account.tokenExpiresAt = newTokenData.expiresAt;
    }
    account.lastSyncedAt = new Date();

    await this.socialAccountRepository.update(account.id, {
      lastSyncedAt: account.lastSyncedAt,
    });
    const saved = account;

    // Populate existing posts up to the plan's retention window right away.
    await this.syncPlatformPosts(saved.id, saved.organizationId, 365).catch((err) => {
      this.logger.warn(
        `[Connect] Initial post sync failed for ${saved.platform} account ${saved.id}: ${getErrorMessage(err)}`,
      );
    });

    return saved;
  }

  async   syncAccount(id: string, organizationId: string): Promise<SocialAccount> {
    const account = await this.getAccount(id, organizationId);

    try {
      // Get latest account info from platform
      // For Facebook pages, pass the accountId to get page info instead of personal profile
      const accountInfo = await this.fetchAccountInfo(account);

      account.accountName = accountInfo.name || accountInfo.username;
      account.followerCount = accountInfo.followerCount || account.followerCount;
      account.profileImageUrl = accountInfo.profileImage || account.profileImageUrl;
      account.lastSyncedAt = new Date();
      account.metadata = { ...account.metadata, ...accountInfo };

      // Targeted update: never overwrite access_token / refresh_token / token_expires_at
      // in case another worker rotated credentials while fetchAccountInfo was in flight.
      await this.socialAccountRepository.update(account.id, {
        accountName: account.accountName,
        followerCount: account.followerCount,
        profileImageUrl: account.profileImageUrl,
        lastSyncedAt: account.lastSyncedAt,
        metadata: account.metadata,
      });
      const saved = account;

    // Populate existing posts up to the plan's retention window right away.
    await this.syncPlatformPosts(saved.id, saved.organizationId, 365).catch((err) => {
      this.logger.warn(
        `[Connect] Initial post sync failed for ${saved.platform} account ${saved.id}: ${getErrorMessage(err)}`,
      );
    });

    return saved;
    } catch (error) {
      // Check if it's a 401 Unauthorized error (multiple ways to detect it)
      const is401Error =
        error.response?.status === 401 ||
        error.response?.data?.error?.code === 401 ||
        error.response?.data?.error?.status === 'UNAUTHENTICATED';

      console.log(`[syncAccount] Error details:`, {
        status: error.response?.status,
        errorCode: error.response?.data?.error?.code,
        errorStatus: error.response?.data?.error?.status,
        is401: is401Error,
        platform: account.platform,
      });

      if (is401Error) {
        console.log(`[syncAccount] Token expired for ${account.platform}, attempting refresh...`);

        // Check if we have a refresh token
        if (!account.refreshToken) {
          console.error(`[syncAccount] No refresh token available for ${account.platform}`);
          throw new BadRequestException('Access token expired and no refresh token available. Please reconnect your account.');
        }

        try {
          // Refresh the token (OAuthTokenService persists rotated credentials inside its lock)
          const refreshedTokens = await this.platformAdapterFactory
            .getAdapter(account.platform)
            .refreshToken(account);

          // Update in-memory account with new tokens
          account.accessToken = refreshedTokens.accessToken;
          if (refreshedTokens.refreshToken) {
            account.refreshToken = refreshedTokens.refreshToken;
          }
          if (refreshedTokens.expiresAt) {
            account.tokenExpiresAt = refreshedTokens.expiresAt;
          }

          console.log(`[syncAccount] Token refreshed successfully for ${account.platform}`);

          // Retry getting account info with new token
          const accountInfo = await this.fetchAccountInfo(account);

          account.accountName = accountInfo.name || accountInfo.username;
          account.followerCount = accountInfo.followerCount || account.followerCount;
          account.profileImageUrl = accountInfo.profileImage || account.profileImageUrl;
          account.lastSyncedAt = new Date();
          account.metadata = { ...account.metadata, ...accountInfo };

          await this.socialAccountRepository.update(account.id, {
            accountName: account.accountName,
            followerCount: account.followerCount,
            profileImageUrl: account.profileImageUrl,
            lastSyncedAt: account.lastSyncedAt,
            metadata: account.metadata,
          });
          const saved = account;

    // Populate existing posts up to the plan's retention window right away.
    await this.syncPlatformPosts(saved.id, saved.organizationId, 365).catch((err) => {
      this.logger.warn(
        `[Connect] Initial post sync failed for ${saved.platform} account ${saved.id}: ${getErrorMessage(err)}`,
      );
    });

    return saved;
        } catch (refreshError) {
          console.error(`[syncAccount] Token refresh failed for ${account.platform}:`, getErrorMessage(refreshError));
          // The refresh error already says what happened and what to do (and has
          // flagged the account for reconnecting when the login is dead).
          throw new BadRequestException(
            getErrorMessage(refreshError) || 'Failed to refresh access token. Please reconnect your account.',
          );
        }
      }

      // If it's not a 401 error, rethrow
      throw error;
    }
  }

  async disconnectAccount(id: string, organizationId: string): Promise<void> {
    const account = await this.getAccount(id, organizationId);

    this.logger.log(`[Disconnect] Starting disconnect process for account ${id} (${account.platform} - ${account.accountName})`);

    // Check if there are any active scheduled posts associated with this account
    const postPlatforms = await this.postPlatformRepository.find({
      where: { socialAccountId: id },
      relations: ['post'],
    });

    this.logger.log(`[Disconnect] Found ${postPlatforms.length} post platform records associated with this account`);

    if (postPlatforms.length > 0) {
      // Count active scheduled posts
      const activeScheduledPosts = postPlatforms.filter(
        pp => pp.post?.status === 'scheduled' || pp.post?.status === 'approved'
      );

      if (activeScheduledPosts.length > 0) {
        throw new BadRequestException(
          `Cannot disconnect account. There are ${activeScheduledPosts.length} scheduled or approved posts associated with this account. ` +
          `Please cancel or publish these posts first before disconnecting the account.`
        );
      }

      // Delete post_platforms records for synced posts (published posts only)
      // Synced posts can be re-imported after reconnecting the account
      const publishedPostPlatforms = postPlatforms.filter(
        pp => pp.post?.status === 'published' || pp.post?.status === 'failed'
      );

      this.logger.log(`[Disconnect] Deleting ${publishedPostPlatforms.length} post platform records for synced/published posts...`);

      if (publishedPostPlatforms.length > 0) {
        await this.postPlatformRepository.remove(publishedPostPlatforms);
        this.logger.log(`[Disconnect] Successfully deleted post platform records`);
      }
    }

    // Now remove the social account (no more foreign key constraints)
    await this.socialAccountRepository.remove(account);

    this.logger.log(`[Disconnect] Successfully disconnected account ${id}`);
  }

  async validateToken(id: string, organizationId: string): Promise<boolean> {
    const account = await this.getAccount(id, organizationId);

    try {
      // Make a test API call to validate token
      await this.fetchAccountInfo(account);
      return true;
    } catch {
      return false;
    }
  }

  getSupportedPlatforms() {
    return [
      {
        id: 'facebook',
        name: 'Facebook',
        oauthSupported: true,
        manualSupported: true,
      },
      {
        id: 'instagram',
        name: 'Instagram',
        oauthSupported: true,
        manualSupported: true,
      },
      {
        id: 'twitter',
        name: 'Twitter/X',
        oauthSupported: true,
        manualSupported: true,
      },
      {
        id: 'linkedin',
        name: 'LinkedIn',
        oauthSupported: true,
        manualSupported: true,
      },
      {
        id: 'tiktok',
        name: 'TikTok',
        oauthSupported: true,
        manualSupported: true,
      },
      {
        id: 'youtube',
        name: 'YouTube',
        oauthSupported: true,
        manualSupported: true,
      },
      {
        id: 'threads',
        name: 'Threads',
        oauthSupported: true,
        manualSupported: true,
      },
      {
        id: 'bluesky',
        // Bluesky authenticates with a handle and app password, not OAuth.
        name: 'Bluesky',
        oauthSupported: false,
        manualSupported: true,
      },
      {
        id: 'mastodon',
        name: 'Mastodon',
        oauthSupported: true,
        manualSupported: true,
      },
      {
        id: 'pinterest',
        name: 'Pinterest',
        oauthSupported: true,
        manualSupported: true,
      },
      {
        id: 'google_business',
        name: 'Google Business Profile',
        oauthSupported: true,
        manualSupported: true,
      },
    ];
  }

  private async exchangeCodeForToken(
    platform: string,
    code: string,
    codeVerifier?: string,
    linkedinMode?: string,
  ): Promise<any> {
    const axios = require('axios');
    // Normalize API base URL to avoid trailing slash mismatches in redirect_uri
    const apiUrlBase = (this.configService.get('API_URL') || '').replace(/\/+$/, '');

    if (platform === 'facebook') {
      try {
        const response = await axios.get('https://graph.facebook.com/v18.0/oauth/access_token', {
          params: {
            client_id: this.configService.get('FACEBOOK_APP_ID'),
            client_secret: this.configService.get('FACEBOOK_APP_SECRET'),
            code,
            redirect_uri: this.redirectUriFor(platform),
          },
        });

        const { access_token, expires_in } = response.data;

        // Exchange short-lived token for long-lived token
        const longLivedResponse = await axios.get('https://graph.facebook.com/v18.0/oauth/access_token', {
          params: {
            grant_type: 'fb_exchange_token',
            client_id: this.configService.get('FACEBOOK_APP_ID'),
            client_secret: this.configService.get('FACEBOOK_APP_SECRET'),
            fb_exchange_token: access_token,
          },
        });

        return {
          accessToken: longLivedResponse.data.access_token,
          refreshToken: null,
          expiresAt: longLivedResponse.data.expires_in
            ? new Date(Date.now() + longLivedResponse.data.expires_in * 1000)
            : new Date(Date.now() + 60 * 24 * 60 * 60 * 1000), // 60 days default
        };
      } catch (error) {
        console.error(`${platform} token exchange error:`, error.response?.data || getErrorMessage(error));
        throw new BadRequestException(`Failed to exchange code for ${platform} token`);
      }
    }

    if (platform === 'instagram') {
      try {
        // Instagram API with Instagram Login (New OAuth flow)
        console.log('[Instagram OAuth] Exchanging code for access token...');

        const response = await axios.post(
          'https://api.instagram.com/oauth/access_token',
          new URLSearchParams({
            client_id: this.configService.get('INSTAGRAM_CLIENT_ID'),
            client_secret: this.configService.get('INSTAGRAM_CLIENT_SECRET'),
            grant_type: 'authorization_code',
            redirect_uri: this.redirectUriFor('instagram'),
            code,
          } as Record<string, string>).toString(),
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
            },
          }
        );

        console.log('[Instagram OAuth] Short-lived token received');
        const tokenPayload = Array.isArray(response.data?.data)
          ? response.data.data[0]
          : response.data;
        const access_token = tokenPayload?.access_token;
        const user_id = tokenPayload?.user_id;
        if (!access_token) {
          throw new BadRequestException('Instagram did not return a short-lived access token.');
        }

        // Exchange for long-lived token (60 days); fall back to short-lived token if Meta rejects the exchange.
        console.log('[Instagram OAuth] Exchanging for long-lived token...');
        const clientSecret = this.configService.get('INSTAGRAM_CLIENT_SECRET');
        let finalAccessToken = access_token;
        let expiresInSeconds = 3600;

        try {
          const longLivedResponse = await axios.get('https://graph.instagram.com/access_token', {
            params: {
              grant_type: 'ig_exchange_token',
              client_secret: clientSecret,
              access_token,
            },
          });
          if (longLivedResponse.data?.access_token) {
            finalAccessToken = longLivedResponse.data.access_token;
            expiresInSeconds = Number(longLivedResponse.data.expires_in) || 60 * 24 * 60 * 60;
          }
          console.log('[Instagram OAuth] Long-lived token received, expires in:', expiresInSeconds);
        } catch (exchangeError: any) {
          console.warn(
            '[Instagram OAuth] Long-lived exchange failed, trying POST fallback:',
            exchangeError.response?.data || getErrorMessage(exchangeError),
          );
          try {
            const postResponse = await axios.post(
              'https://graph.instagram.com/access_token',
              new URLSearchParams({
                grant_type: 'ig_exchange_token',
                client_secret: clientSecret,
                access_token,
              } as Record<string, string>).toString(),
              { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
            );
            if (postResponse.data?.access_token) {
              finalAccessToken = postResponse.data.access_token;
              expiresInSeconds = Number(postResponse.data.expires_in) || 60 * 24 * 60 * 60;
            }
          } catch (postError: any) {
            console.warn(
              '[Instagram OAuth] Long-lived exchange unavailable, using short-lived token:',
              postError.response?.data || getErrorMessage(postError),
            );
          }
        }

        return {
          accessToken: finalAccessToken,
          refreshToken: null,
          userId: user_id,
          expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
        };
      } catch (error) {
        console.error('[Instagram OAuth] Token exchange error:', error.response?.data || getErrorMessage(error));
        throw new BadRequestException(
          `Failed to exchange code for Instagram token: ${error.response?.data?.error_message || error.message}`
        );
      }
    }

    if (platform === 'twitter') {
      try {
        console.log('[Twitter OAuth] Exchanging code for access token...');
        console.log('[Twitter OAuth] Code verifier present:', !!codeVerifier);

        const clientId = this.configService.get('TWITTER_CLIENT_ID');
        const clientSecret = this.configService.get('TWITTER_CLIENT_SECRET');

        let response;
        const baseParams: Record<string, string> = {
          code,
          grant_type: 'authorization_code',
          redirect_uri: this.redirectUriFor('twitter'),
          client_id: clientId,
        };

        if (codeVerifier) {
          baseParams['code_verifier'] = codeVerifier;
        }

        const body = new URLSearchParams(baseParams).toString();
        console.log('[Twitter OAuth] Token request params:', Object.keys(baseParams));

        if (clientSecret) {
          // Confidential client: include Basic auth; keep code_verifier if present
          console.log('[Twitter OAuth] Using confidential client flow (Basic auth)');
          const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
          response = await axios.post(
            'https://api.x.com/2/oauth2/token',
            body,
            {
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Authorization': `Basic ${credentials}`,
              },
            }
          );
        } else {
          // Public client with PKCE: no Authorization header
          if (!codeVerifier) {
            throw new BadRequestException('Code verifier is required for Twitter OAuth (PKCE)');
          }
          console.log('[Twitter OAuth] Using public client PKCE flow');
          response = await axios.post(
            'https://api.x.com/2/oauth2/token',
            body,
            {
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
              },
            }
          );
        }

        console.log('[Twitter OAuth] Token exchange successful');

        return {
          accessToken: response.data.access_token,
          refreshToken: response.data.refresh_token,
          expiresAt: response.data.expires_in
            ? new Date(Date.now() + response.data.expires_in * 1000)
            : new Date(Date.now() + 7200 * 1000), // 2 hours default
        };
      } catch (error) {
        const data = error.response?.data;
        console.error('Twitter token exchange error:', data || getErrorMessage(error));
        const details = data?.error_description || data?.error || getErrorMessage(error);
        throw new BadRequestException(`Failed to exchange code for Twitter token: ${details}`);
      }
    }

    if (platform === 'linkedin') {
      try {
        console.log('[LinkedIn OAuth] Exchanging code for access token...');
        const li = this.linkedinCredentials(linkedinMode);

        const response = await axios.post(
          'https://www.linkedin.com/oauth/v2/accessToken',
          new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: li.redirectUri,
            client_id: li.clientId,
            client_secret: li.clientSecret,
          } as Record<string, string>).toString(),
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
            },
          }
        );

        console.log('[LinkedIn OAuth] Token exchange successful');

        return {
          accessToken: response.data.access_token,
          refreshToken: response.data.refresh_token,
          expiresAt: response.data.expires_in
            ? new Date(Date.now() + response.data.expires_in * 1000)
            : new Date(Date.now() + 5184000 * 1000), // 60 days default
        };
      } catch (error) {
        console.error('LinkedIn token exchange error:', error.response?.data || getErrorMessage(error));
        throw new BadRequestException(`Failed to exchange code for LinkedIn token: ${error.response?.data?.error_description || getErrorMessage(error)}`);
      }
    }

    if (platform === 'youtube') {
      try {
        console.log('[YouTube OAuth] Exchanging code for access token...');

        const response = await axios.post(
          'https://oauth2.googleapis.com/token',
          new URLSearchParams({
            code,
            client_id: this.configService.get('GOOGLE_CLIENT_ID'),
            client_secret: this.configService.get('GOOGLE_CLIENT_SECRET'),
            redirect_uri: this.redirectUriFor('youtube'),
            grant_type: 'authorization_code',
          } as Record<string, string>).toString(),
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
            },
          }
        );

        console.log('[YouTube OAuth] Token exchange successful');

        return {
          accessToken: response.data.access_token,
          refreshToken: response.data.refresh_token,
          expiresAt: response.data.expires_in
            ? new Date(Date.now() + response.data.expires_in * 1000)
            : new Date(Date.now() + 3600 * 1000), // 1 hour default
        };
      } catch (error) {
        console.error('YouTube token exchange error:', error.response?.data || getErrorMessage(error));
        throw new BadRequestException(`Failed to exchange code for YouTube token: ${error.response?.data?.error_description || getErrorMessage(error)}`);
      }
    }

    if (platform === 'tiktok') {
      try {
        console.log('[TikTok OAuth] Exchanging code for access token...');

        // TikTok's v2 token endpoint rejects JSON; it requires form encoding.
        const response = await axios.post(
          'https://open.tiktokapis.com/v2/oauth/token/',
          new URLSearchParams({
            client_key: this.configService.get('TIKTOK_CLIENT_KEY'),
            client_secret: this.configService.get('TIKTOK_CLIENT_SECRET'),
            code,
            grant_type: 'authorization_code',
            redirect_uri: this.redirectUriFor('tiktok'),
          } as Record<string, string>).toString(),
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
            },
          }
        );

        console.log('[TikTok OAuth] Token exchange successful');
        console.log('[TikTok OAuth] Response:', JSON.stringify(response.data, null, 2));

        return {
          accessToken: response.data.data?.access_token || response.data.access_token,
          refreshToken: response.data.data?.refresh_token || response.data.refresh_token,
          expiresAt: response.data.data?.expires_in
            ? new Date(Date.now() + response.data.data.expires_in * 1000)
            : response.data.expires_in
            ? new Date(Date.now() + response.data.expires_in * 1000)
            : new Date(Date.now() + 86400 * 1000), // 24 hours default
        };
      } catch (error) {
        console.error('[TikTok OAuth] Token exchange error:', error.response?.data || getErrorMessage(error));
        throw new BadRequestException(`Failed to exchange code for TikTok token: ${error.response?.data?.error_description || error.response?.data?.error || getErrorMessage(error)}`);
      }
    }

    if (platform === 'threads') {
      try {
        const shortLived = await axios.post(
          'https://graph.threads.net/oauth/access_token',
          new URLSearchParams({
            client_id: this.configService.get('THREADS_APP_ID'),
            client_secret: this.configService.get('THREADS_APP_SECRET'),
            grant_type: 'authorization_code',
            redirect_uri: this.redirectUriFor('threads'),
            code,
          } as Record<string, string>).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        );

        // Short-lived Threads tokens last an hour; exchange for the 60-day token.
        const longLived = await axios.get('https://graph.threads.net/access_token', {
          params: {
            grant_type: 'th_exchange_token',
            client_secret: this.configService.get('THREADS_APP_SECRET'),
            access_token: shortLived.data.access_token,
          },
        });

        return {
          accessToken: longLived.data.access_token,
          refreshToken: null,
          userId: shortLived.data.user_id,
          expiresAt: new Date(Date.now() + (longLived.data.expires_in || 5184000) * 1000),
        };
      } catch (error) {
        console.error('[Threads OAuth] Token exchange error:', error.response?.data || getErrorMessage(error));
        throw new BadRequestException(
          `Failed to exchange code for Threads token: ${error.response?.data?.error_message || getErrorMessage(error)}`,
        );
      }
    }

    if (platform === 'pinterest') {
      try {
        const credentials = Buffer.from(
          `${this.configService.get('PINTEREST_APP_ID')}:${this.configService.get('PINTEREST_APP_SECRET')}`,
        ).toString('base64');

        const pinterestBase = (
          this.configService.get('PINTEREST_API_URL') || 'https://api.pinterest.com/v5'
        ).replace(/\/+$/, '');
        const response = await axios.post(
          `${pinterestBase}/oauth/token`,
          new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: this.redirectUriFor('pinterest'),
          } as Record<string, string>).toString(),
          {
            headers: {
              Authorization: `Basic ${credentials}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
          },
        );

        console.log('[Pinterest OAuth] Token exchange succeeded, granted scopes:', response.data.scope);

        return {
          accessToken: response.data.access_token,
          refreshToken: response.data.refresh_token,
          expiresAt: new Date(Date.now() + (response.data.expires_in || 2592000) * 1000),
        };
      } catch (error) {
        console.error('[Pinterest OAuth] Token exchange error:', error.response?.data || getErrorMessage(error));
        throw new BadRequestException(
          `Failed to exchange code for Pinterest token: ${error.response?.data?.message || getErrorMessage(error)}`,
        );
      }
    }

    if (platform === 'google_business') {
      try {
        const response = await axios.post(
          'https://oauth2.googleapis.com/token',
          new URLSearchParams({
            client_id: this.configService.get('GOOGLE_CLIENT_ID'),
            client_secret: this.configService.get('GOOGLE_CLIENT_SECRET'),
            code,
            grant_type: 'authorization_code',
            redirect_uri: this.redirectUriFor('google_business'),
          } as Record<string, string>).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        );

        return {
          accessToken: response.data.access_token,
          refreshToken: response.data.refresh_token,
          expiresAt: new Date(Date.now() + (response.data.expires_in || 3600) * 1000),
        };
      } catch (error) {
        console.error('[Google Business OAuth] Token exchange error:', error.response?.data || getErrorMessage(error));
        throw new BadRequestException(
          `Failed to exchange code for Google Business token: ${error.response?.data?.error_description || getErrorMessage(error)}`,
        );
      }
    }

    if (platform === 'mastodon') {
      try {
        const instanceUrl = (
          this.configService.get('MASTODON_INSTANCE_URL') || 'https://mastodon.social'
        ).replace(/\/+$/, '');

        const response = await axios.post(
          `${instanceUrl}/oauth/token`,
          new URLSearchParams({
            client_id: this.configService.get('MASTODON_CLIENT_ID'),
            client_secret: this.configService.get('MASTODON_CLIENT_SECRET'),
            grant_type: 'authorization_code',
            redirect_uri: this.redirectUriFor('mastodon'),
            code,
            scope: 'read write',
          } as Record<string, string>).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        );

        return {
          accessToken: response.data.access_token,
          refreshToken: null,
          // Mastodon tokens do not expire.
          expiresAt: null,
          metadata: { instanceUrl },
        };
      } catch (error) {
        console.error('[Mastodon OAuth] Token exchange error:', error.response?.data || getErrorMessage(error));
        throw new BadRequestException(
          `Failed to exchange code for Mastodon token: ${error.response?.data?.error_description || getErrorMessage(error)}`,
        );
      }
    }

    // No placeholder data - throw error for unsupported platforms
    throw new BadRequestException(`Platform "${platform}" is not supported yet. Please implement OAuth for this platform first.`);
  }

  /**
   * Platforms whose connect flow is hand-rolled below rather than delegated to the
   * adapter layer. They stay that way because their callbacks return a selection step
   * (a Facebook Page, a LinkedIn organization, an Instagram account) instead of a
   * finished account. Everything else is served by its adapter, so adding a channel
   * means writing an adapter and nothing here.
   */
  private static readonly LEGACY_CONNECT_PLATFORMS: ReadonlySet<string> = new Set([
    'facebook',
    'instagram',
    'twitter',
    'linkedin',
    'youtube',
    'tiktok',
  ]);

  /**
   * Platforms with a bespoke profile lookup in getAccountInfo(). Instagram is absent on
   * purpose: its adapter reads the same Graph fields and needs no duplicate here.
   */
  private static readonly LEGACY_ACCOUNT_INFO_PLATFORMS: ReadonlySet<string> = new Set([
    'facebook',
    'twitter',
    'linkedin',
    'youtube',
    'tiktok',
  ]);

  /**
   * Platforms that can renew access without a stored refresh token — Bluesky recreates a
   * session from the app password, Mastodon tokens simply never expire.
   */
  private static readonly SELF_RENEWING_PLATFORMS: ReadonlySet<string> = new Set([
    'bluesky',
    'mastodon',
  ]);

  /**
   * The OAuth redirect URI for a platform.
   *
   * Derived from API_URL by default, but a per-platform <PLATFORM>_REDIRECT_URI wins when
   * set. That override is what lets one channel point somewhere else without moving every
   * other channel with it — Instagram business login, for instance, refuses
   * http://localhost and needs an HTTPS tunnel while the rest stay local.
   *
   * The authorize step and the token exchange must send byte-identical values, so both
   * read this one place.
   */
  /**
   * The TikTok scopes to request.
   *
   * TikTok rejects the whole authorization when an app asks for a scope it has not been
   * granted, and `video.publish` is only granted after the content-posting audit. So the
   * request is aligned to TIKTOK_POST_MODE: publishing straight to a profile asks for
   * video.publish, while the default inbox mode asks only for video.upload. TIKTOK_SCOPE
   * overrides both when an app has an unusual grant.
   */
  /**
   * The LinkedIn versioned-API date header.
   *
   * LinkedIn sunsets a version roughly a year after release and rejects requests naming a
   * retired one, so this is configurable rather than pinned in code. The default is the
   * value this integration was written against — set LINKEDIN_API_VERSION to the current
   * version from LinkedIn's docs if organization calls start failing.
   */
  private linkedinApiVersion(): string {
    return (this.configService.get<string>('LINKEDIN_API_VERSION') || '').trim() || '202301';
  }

  /**
   * What each platform is actually asked for at the consent screen.
   *
   * One table, read both by the authorization URL and by the connect dialog. It used to
   * be two: the scope strings lived here and the dialog listed its own hard-coded set,
   * which had drifted to the point of showing two Facebook permissions where eleven were
   * being requested. Somebody deciding whether to connect an account was reading a list
   * that was not the list.
   *
   * Several are overridable by environment, because which scopes are even valid depends
   * on the products enabled on the app — so the honest answer can only come from here,
   * at run time, not from a constant compiled into the frontend.
   */
  scopeFor(platform: string): string {
    switch (platform) {
      case 'facebook':
        // read_insights unlocks /{post-id}/insights — without it impressions, reach and
        // engagement come back as a permissions error and analytics read zero.
        // instagram_basic unlocks business_discovery, the official route to public
        // Instagram Business profiles through the Page that owns your own IG account.
        // pages_messaging carries Page direct messages into the inbox; without it
        // conversations come back empty, which reads as "no messages" rather than as a
        // missing permission.
        return (
          this.configService.get('FACEBOOK_SCOPE') ||
          'public_profile,pages_show_list,pages_read_engagement,pages_manage_posts,pages_manage_metadata,pages_read_user_content,pages_manage_engagement,pages_messaging,read_insights,instagram_basic,business_management'
        );

      case 'instagram':
        // Instagram API with Instagram Login. These replace the business_* scopes
        // deprecated in January 2025.
        return (
          this.configService.get('INSTAGRAM_SCOPE') ||
          'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_messages,instagram_business_manage_comments,instagram_business_manage_insights'
        );

      case 'twitter':
        return (
          this.configService.get('TWITTER_SCOPE') ||
          'tweet.read tweet.write users.read offline.access media.write'
        );

      case 'linkedin':
        // Organization posting needs r_organization_admin, w_organization_social and
        // rw_organization_admin, which require Marketing API approval — hence the env
        // override rather than a wider default that would fail review for everyone.
        return this.configService.get('LINKEDIN_SCOPE') || 'openid profile email w_member_social';

      case 'tiktok':
        return this.tiktokScope();

      case 'youtube':
        // force-ssl is what reading and replying to comments needs; upload and
        // readonly cover publishing and analytics but answer comment requests with
        // "insufficient authentication scopes".
        return (
          this.configService.get('YOUTUBE_SCOPE') ||
          [
            'https://www.googleapis.com/auth/youtube.upload',
            'https://www.googleapis.com/auth/youtube.readonly',
            'https://www.googleapis.com/auth/youtube.force-ssl',
          ].join(' ')
        );

      case 'threads':
        // Reply access (threads_read_replies, threads_manage_replies) is needed for the
        // inbox and Threads webhooks; set THREADS_SCOPE to include it once the Threads
        // app has those permissions, since asking for one it lacks fails the login.
        return (
          this.configService.get('THREADS_SCOPE') ||
          'threads_basic,threads_content_publish,threads_manage_insights'
        );

      case 'pinterest':
        return (
          this.configService.get('PINTEREST_SCOPE') ||
          'boards:read,boards:write,pins:read,pins:write,user_accounts:read'
        );

      case 'google_business':
        return 'https://www.googleapis.com/auth/business.manage';

      case 'mastodon':
        return 'read write';

      case 'bluesky':
        return this.blueskyOAuth().getScope();

      default:
        return '';
    }
  }

  /** Every platform's requested scopes, keyed by platform id. */
  getPlatformScopes(): Record<string, string[]> {
    const platforms = [
      'facebook',
      'instagram',
      'twitter',
      'linkedin',
      'tiktok',
      'youtube',
      'threads',
      'pinterest',
      'bluesky',
      'google_business',
      'mastodon',
    ];

    return Object.fromEntries(
      platforms.map((platform) => [platform, this.requestedScopes(platform)]),
    );
  }

  /** The same list, split for display. Scope strings are space- or comma-separated. */
  requestedScopes(platform: string): string[] {
    return this.scopeFor(platform)
      .split(/[\s,]+/)
      .map((scope) => scope.trim())
      .filter(Boolean);
  }

  private tiktokScope(): string {
    const override = (this.configService.get<string>('TIKTOK_SCOPE') || '').trim();
    if (override) {
      return override;
    }

    // video.list is deliberately absent: it is not granted by default, and one
    // ungranted scope fails the whole authorization. Add it through TIKTOK_SCOPE once
    // the app has it — post and analytics syncing for TikTok needs it.
    const base = ['user.info.basic', 'user.info.profile', 'user.info.stats'];
    const posting =
      this.configService.get('TIKTOK_POST_MODE') === 'DIRECT_POST'
        ? 'video.publish'
        : 'video.upload';

    return [...base, posting].join(',');
  }

  private redirectUriFor(platform: string): string {
    const override = (this.configService.get<string>(`${platform.toUpperCase()}_REDIRECT_URI`) || '').trim();
    if (override) {
      return override.replace(/\/+$/, '');
    }

    const apiUrlBase = (this.configService.get('API_URL') || '').replace(/\/+$/, '');
    return `${apiUrlBase}/api/v1/social-accounts/${platform}/callback`;
  }

  private usesAdapterConnect(platform: string): boolean {
    return (
      !SocialAccountsService.LEGACY_CONNECT_PLATFORMS.has(platform) &&
      this.platformAdapterFactory.isPlatformSupported(platform as PlatformType)
    );
  }

  /**
   * Build an account through its platform adapter and upsert it.
   *
   * The adapter returns a fully-formed Partial<SocialAccount>, including the metadata its
   * own post() reads back later, so the result is persisted as given rather than
   * reassembled from a profile lookup.
   */
  private async connectViaAdapter(
    platform: PlatformType,
    oauthData: PlatformOAuthData,
    organizationId: string,
    clientId?: string,
  ): Promise<SocialAccount> {
    // Checked before the handshake: finishing an OAuth round trip and then
    // refusing the account wastes the person's time and leaves a granted app
    // connection behind on the platform.
    await this.limitsService.checkSocialAccountLimit(organizationId, platform);

    const adapter = this.platformAdapterFactory.getAdapter(platform);
    const connected = await adapter.connect(oauthData, organizationId, clientId);

    // Match on the client too, so reconnecting an account at organization level cannot
    // take over the same channel connected for one of the organization's clients.
    const existingAccount = await this.socialAccountRepository.findOne({
      where: {
        organizationId,
        platform,
        accountId: connected.accountId,
        clientId: clientId ?? IsNull(),
      },
    });

    let savedAccount: SocialAccount;

    if (existingAccount) {
      existingAccount.accountName = connected.accountName || existingAccount.accountName;
      existingAccount.accessToken = connected.accessToken as string;
      existingAccount.refreshToken = connected.refreshToken ?? existingAccount.refreshToken;
      existingAccount.tokenExpiresAt = connected.tokenExpiresAt as Date;
      existingAccount.profileImageUrl =
        connected.profileImageUrl || existingAccount.profileImageUrl;
      existingAccount.followerCount = connected.followerCount ?? existingAccount.followerCount;
      existingAccount.metadata = { ...existingAccount.metadata, ...connected.metadata };
      existingAccount.isActive = true;
      existingAccount.lastSyncedAt = new Date();

      this.logger.log(`[Connect] Updated ${platform} account ${existingAccount.id}`);
      savedAccount = await this.socialAccountRepository.save(existingAccount);
    } else {
      const account = this.socialAccountRepository.create({
        ...connected,
        organizationId,
        // Set relations so organization_id and client_id are populated
        organization: { id: organizationId } as any,
        ...(clientId ? { clientId, client: { id: clientId } as any } : { clientId: undefined }),
        isActive: true,
        lastSyncedAt: new Date(),
      } as any);

      savedAccount = (await this.socialAccountRepository.save(account)) as any;
      this.logger.log(`[Connect] Saved ${platform} account ${savedAccount.id}`);
    }

    // Populate existing posts right away so the channel isn't empty after connecting;
    // a failed initial sync must not fail the connection itself.
    await this.syncPlatformPosts(savedAccount.id, organizationId, 365).catch((err) => {
      this.logger.warn(
        `[Connect] Initial post sync failed for ${platform} account ${savedAccount.id}: ${getErrorMessage(err)}`,
      );
    });

    return savedAccount;
  }

  /**
   * Profile lookup for an account that is already connected.
   *
   * Platforms with a bespoke branch in getAccountInfo() keep it; the rest go through
   * their adapter and are normalised onto the same shape the callers read.
   */
  private async fetchAccountInfo(account: SocialAccount): Promise<any> {
    if (SocialAccountsService.LEGACY_ACCOUNT_INFO_PLATFORMS.has(account.platform)) {
      return this.getAccountInfo(
        account.platform,
        account.accessToken,
        account.platform === 'facebook' ? account.accountId : undefined,
      );
    }

    const fresh = await this.ensureFreshToken(account);
    const adapter = this.platformAdapterFactory.getAdapter(fresh.platform);

    // Audience numbers often live behind a separate insights call (Threads, TikTok), and
    // some platforms have no follower concept at all (Google Business) — a failure there
    // should not fail the profile sync.
    const [info, metrics] = await Promise.all([
      adapter.getAccountInfo(fresh),
      adapter.getAudienceMetrics(fresh).catch(() => undefined),
    ]);

    return this.normalizeAdapterAccountInfo(info, fresh, metrics);
  }

  /**
   * Map a platform profile onto the { id, name, username, followerCount, profileImage }
   * shape the connect and sync paths expect. The raw response is spread underneath so
   * platform-specific fields survive into account metadata.
   */
  private normalizeAdapterAccountInfo(
    info: Record<string, any>,
    account: Partial<SocialAccount>,
    metrics?: PlatformAudienceMetrics,
  ): Record<string, any> {
    return {
      ...info,
      id: info.id || info.did || info.name || account.accountId,
      name:
        info.title || // Google Business Profile names a location, not a person
        info.display_name ||
        info.displayName ||
        info.name ||
        info.username ||
        info.handle ||
        account.accountName,
      username: info.username || info.acct || info.handle || account.accountName,
      followerCount:
        metrics?.followers ??
        info.followers_count ??
        info.followersCount ??
        info.follower_count ??
        info.fan_count ??
        account.followerCount ??
        0,
      profileImage:
        info.avatar ||
        info.avatar_url ||
        info.profile_image ||
        info.profile_image_url ||
        info.profile_picture_url ||
        info.threads_profile_picture_url ||
        account.profileImageUrl,
    };
  }

  /**
   * Refresh the access token when it is at or near expiry.
   *
   * OAuthTokenService serializes refreshes across processes and persists rotated
   * credentials atomically inside its lock, so we do not issue a full-row save() here.
   */
  private async ensureFreshToken(account: SocialAccount): Promise<SocialAccount> {
    if (!account.tokenExpiresAt) {
      return account;
    }

    const bufferMinutes = account.platform === PlatformType.BLUESKY ? 5 : 30;
    const msUntilExpiry = new Date(account.tokenExpiresAt).getTime() - Date.now();
    if (msUntilExpiry > bufferMinutes * 60 * 1000) {
      return account;
    }

    try {
      const refreshed = await this.platformAdapterFactory
        .getAdapter(account.platform)
        .refreshToken(account);

      account.accessToken = refreshed.accessToken;
      if (refreshed.refreshToken) {
        account.refreshToken = refreshed.refreshToken;
      }
      if (refreshed.expiresAt) {
        account.tokenExpiresAt = refreshed.expiresAt;
      }

      return account;
    } catch (error) {
      this.logger.warn(
        `[Token] Could not refresh ${account.platform} token for account ${account.id}: ${getErrorMessage(error)}`,
      );
      return account;
    }
  }

  /**
   * Fetch a timeline through the platform adapter and map PlatformPost onto the shape
   * importPlatformPosts persists (adapters name things id/publishedAt/url, and report
   * video plays as `views`).
   */
  private async fetchPostsViaAdapter(account: SocialAccount, days: number) {
    const fresh = await this.ensureFreshToken(account);
    const posts = await this.platformAdapterFactory
      .getAdapter(fresh.platform)
      .fetchPosts(fresh, days);

    return posts.map(post => ({
      platformPostId: post.id,
      title: (post as any).title,
      content: post.content || '',
      createdAt: post.publishedAt ? new Date(post.publishedAt) : new Date(),
      mediaUrls: post.mediaUrls || [],
      thumbnailUrl: post.thumbnailUrl,
      embedUrl: post.embedUrl,
      linkUrl: post.url,
      contentType: post.contentType || this.inferContentType(post.mediaUrls),
      analytics: {
        // Video platforms report a view count and no impressions of their own —
        // for them a view is the impression, and engagement rate divides by it.
        impressions: post.analytics?.impressions || post.analytics?.views || 0,
        // Reach stays 0 where the platform does not expose it (TikTok does not);
        // it is left empty rather than filled with a stand-in.
        reach: post.analytics?.reach || 0,
        // Platforms that report no engagement figure of their own still report the
        // interactions that make it up; summing them is closer to the truth than 0.
        engagement:
          post.analytics?.engagement ||
          (post.analytics?.likes || 0) +
            (post.analytics?.comments || 0) +
            (post.analytics?.shares || 0) +
            (post.analytics?.saves || 0),
        clicks: post.analytics?.clicks || 0,
        likes: post.analytics?.likes || 0,
        comments: post.analytics?.comments || 0,
        shares: post.analytics?.shares || 0,
        saves: post.analytics?.saves || 0,
        videoViews: post.analytics?.views || 0,
      },
    }));
  }

  private isVideoMediaUrl(url?: string): boolean {
    return !!url && /\.(mp4|mov|m4v|webm|avi|mkv)(\?|$)/i.test(url);
  }

  private inferContentType(mediaUrls?: string[]): string {
    if (!mediaUrls || mediaUrls.length === 0) {
      return ContentType.TEXT;
    }
    if (mediaUrls.length > 1) {
      return ContentType.CAROUSEL;
    }
    return this.isVideoMediaUrl(mediaUrls[0])
      ? ContentType.VIDEO
      : ContentType.IMAGE;
  }

  private async getAccountInfo(platform: string, accessToken: string, platformAccountId?: string): Promise<any> {
    const axios = require('axios');

    if (platform === 'facebook') {
      try {
        // If facebookPageId is provided, get Page info; otherwise get personal profile
        const endpoint = platformAccountId
          ? `https://graph.facebook.com/v18.0/${platformAccountId}`
          : 'https://graph.facebook.com/v18.0/me';

        const fields = platformAccountId
          ? 'id,name,picture,fan_count,followers_count'
          : 'id,name,picture';

        const response = await axios.get(endpoint, {
          params: {
            access_token: accessToken,
            fields: fields,
          },
        });

        return {
          id: response.data.id,
          name: response.data.name,
          username: response.data.name,
          followerCount: response.data.fan_count || response.data.followers_count || 0,
          profileImage: response.data.picture?.data?.url,
        };
      } catch (error) {
        console.error('Failed to get Facebook account info:', error.response?.data || getErrorMessage(error));
        throw new BadRequestException('Failed to get Facebook account information');
      }
    }

    if (platform === 'twitter') {
      try {
        console.log('[Twitter] Fetching account information...');

        const response = await axios.get('https://api.x.com/2/users/me', {
          params: {
            'user.fields': 'id,name,username,profile_image_url,public_metrics',
          },
          headers: {
            'Authorization': `Bearer ${accessToken}`,
          },
        });

        console.log('[Twitter] Account info fetched successfully');

        return {
          id: response.data.data.id,
          name: response.data.data.name,
          username: response.data.data.username,
          followerCount: response.data.data.public_metrics?.followers_count || 0,
          profileImage: response.data.data.profile_image_url,
        };
      } catch (error) {
        const errorData = error.response?.data;
        console.error('Failed to get Twitter account info:', errorData || getErrorMessage(error));

        // Handle specific Twitter API errors with helpful messages
        if (errorData?.reason === 'client-not-enrolled') {
          throw new BadRequestException(
            `Twitter API Configuration Error: ${errorData.title || 'Client Forbidden'}. ` +
            `${errorData.detail || 'Your Twitter app needs to be attached to a Project with appropriate API access level'}. ` +
            `Please visit the Twitter Developer Portal (https://developer.x.com/en/portal/projects) to: ` +
            `1) Create a Project if you don't have one, ` +
            `2) Attach your Twitter app to the Project, ` +
            `3) Ensure you have the appropriate API access level (at least Essential access).`
          );
        }

        // Handle other Twitter API errors
        if (errorData?.title) {
          throw new BadRequestException(
            `Twitter API Error: ${errorData.title}. ${errorData.detail || getErrorMessage(error)}`
          );
        }

        throw new BadRequestException('Failed to get Twitter account information');
      }
    }

    if (platform === 'linkedin') {
      try {
        console.log('[LinkedIn] Fetching account information...');

        // Get user profile
        const profileResponse = await axios.get('https://api.linkedin.com/v2/userinfo', {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
          },
        });

        console.log('[LinkedIn] Account info fetched successfully');

        return {
          id: profileResponse.data.sub,
          name: profileResponse.data.name,
          username: profileResponse.data.email?.split('@')[0] || profileResponse.data.name,
          followerCount: 0, // LinkedIn doesn't provide follower count via basic profile API
          profileImage: profileResponse.data.picture,
        };
      } catch (error) {
        console.error('Failed to get LinkedIn account info:', error.response?.data || getErrorMessage(error));
        throw new BadRequestException('Failed to get LinkedIn account information');
      }
    }

    if (platform === 'youtube') {
      try {
        console.log('[YouTube] Fetching channel information...');

        // Get user's YouTube channel info
        const response = await axios.get('https://www.googleapis.com/youtube/v3/channels', {
          params: {
            part: 'snippet,statistics',
            mine: true,
          },
          headers: {
            'Authorization': `Bearer ${accessToken}`,
          },
        });

        console.log('[YouTube] Channel info fetched successfully');

        if (!response.data.items || response.data.items.length === 0) {
          throw new BadRequestException('No YouTube channel found for this account');
        }

        const channel = response.data.items[0];

        return {
          id: channel.id,
          name: channel.snippet.title,
          username: channel.snippet.customUrl || channel.snippet.title,
          followerCount: parseInt(channel.statistics.subscriberCount) || 0,
          profileImage: channel.snippet.thumbnails?.high?.url || channel.snippet.thumbnails?.default?.url,
        };
      } catch (error) {
        console.error('Failed to get YouTube channel info:', error.response?.data || getErrorMessage(error));

        // If it's a 401 error, preserve the error structure for token refresh handling
        if (error.response?.status === 401 || error.response?.data?.error?.code === 401) {
          // Re-throw with the original error structure so syncAccount can detect it
          const authError: any = new BadRequestException('Failed to get YouTube channel information');
          authError.response = error.response; // Preserve the original response
          throw authError;
        }

        throw new BadRequestException('Failed to get YouTube channel information');
      }
    }

    if (platform === 'tiktok') {
      // /v2/user/info/ is a GET whose fields are a comma-separated query
      // parameter, not a POST body.
      const fetchUserFields = async (fields: string[]) => {
        const response = await axios.get('https://open.tiktokapis.com/v2/user/info/', {
          params: { fields: fields.join(',') },
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        return response.data?.data?.user || {};
      };

      try {
        console.log('[TikTok] Fetching user information...');

        // Identity fields come with user.info.basic, which every connection has.
        const userData = await fetchUserFields([
          'open_id',
          'union_id',
          'avatar_url',
          'display_name',
        ]);

        // Profile details need user.info.profile. Ask separately so a missing
        // scope does not block connecting the account.
        let profile: any = {};
        try {
          profile = await fetchUserFields([
            'username',
            'bio_description',
            'is_verified',
            'profile_deep_link',
            'profile_web_link',
          ]);
        } catch (profileError) {
          this.logger.warn(
            '[TikTok] Could not fetch profile details (user.info.profile may not be granted):',
            profileError.response?.data?.error?.message || getErrorMessage(profileError),
          );
        }

        // The counts need user.info.stats on top. Ask for them separately so a
        // missing scope costs the follower count rather than the whole connection.
        let stats: any = {};
        try {
          stats = await fetchUserFields(['follower_count', 'following_count', 'likes_count', 'video_count']);
        } catch (statsError) {
          this.logger.warn(
            '[TikTok] Could not fetch profile stats (user.info.stats may not be granted):',
            statsError.response?.data?.error?.message || getErrorMessage(statsError),
          );
        }

        console.log('[TikTok] User info fetched successfully');

        return {
          id: userData.open_id || userData.union_id,
          name: userData.display_name || profile.username || 'TikTok User',
          username: profile.username || userData.display_name || 'TikTok User',
          followerCount: stats.follower_count || 0,
          followingCount: stats.following_count ?? undefined,
          likesCount: stats.likes_count ?? undefined,
          videoCount: stats.video_count ?? undefined,
          bioDescription: profile.bio_description || undefined,
          isVerified: typeof profile.is_verified === 'boolean' ? profile.is_verified : undefined,
          profileDeepLink: profile.profile_deep_link || undefined,
          profileWebLink: profile.profile_web_link || undefined,
          profileImage: userData.avatar_url || userData.avatar_url_100,
        };
      } catch (error) {
        const reason =
          error.response?.data?.error?.message ||
          error.response?.data?.error?.code ||
          getErrorMessage(error);
        console.error('[TikTok] Failed to get user info:', error.response?.data || reason);
        throw new BadRequestException(`Failed to get TikTok account information: ${reason}`);
      }
    }

    // Everything else is served by its platform adapter, so a new channel only has to
    // exist there. No placeholder data: an unknown platform is still an error.
    if (!this.platformAdapterFactory.isPlatformSupported(platform as PlatformType)) {
      throw new BadRequestException(
        `Platform "${platform}" is not supported yet. Please implement an adapter for this platform first.`,
      );
    }

    const stub = {
      platform: platform as PlatformType,
      accessToken,
      // Most adapters read the profile of whichever account the token belongs to; the
      // Graph-style ones need an id, and "me" resolves to the token owner there.
      accountId: platformAccountId || 'me',
      metadata: {},
    } as SocialAccount;

    return this.normalizeAdapterAccountInfo(
      await this.platformAdapterFactory.getAdapter(stub.platform).getAccountInfo(stub),
      stub,
    );
  }

  // Posting methods for each platform
  async postToFacebook(
    accountId: string,
    content: string,
    mediaUrls?: string[],
    organizationId?: string,
    isStory = false,
  ): Promise<any> {
    const account = await this.socialAccountRepository.findOne({
      where: { id: accountId },
    });

    if (!account) {
      throw new NotFoundException('Social account not found');
    }

    const axios = require('axios');
    const FormData = require('form-data');
    const fs = require('fs');
    const path = require('path');

    try {
      if (isStory) {
        // Stories are their own graph edges (photo_stories / video_stories) and
        // take no caption, so they never go through the feed branches below.
        if (!mediaUrls || mediaUrls.length === 0) {
          throw new BadRequestException('A Facebook story needs an image or a video');
        }
        const storyMedia = mediaUrls[0];
        return await publishFacebookStory(
          account.accountId,
          account.accessToken,
          storyMedia,
          this.resolveLocalMediaPath(storyMedia),
        );
      }

      // Several images go out as one album post: each photo is uploaded unpublished,
      // then attached to a single feed post in order. Only the first used to be sent,
      // so a 7-image carousel reached Facebook as its cover alone. Facebook cannot mix
      // video into an album, so a set containing a video still posts its first item.
      const images = (mediaUrls || []).slice(0, 10);
      if (images.length > 1 && !images.some((u) => this.isVideoMediaUrl(u))) {
        const photoIds = await Promise.all(
          images.map(async (url) => {
            const localFilePath = this.resolveLocalMediaPath(url);
            if (localFilePath) {
              if (!fs.existsSync(localFilePath)) {
                throw new BadRequestException(`Media file not found: ${localFilePath}`);
              }
              const form = new FormData();
              form.append('access_token', account.accessToken);
              form.append('published', 'false');
              form.append('source', fs.createReadStream(localFilePath));
              const res = await axios.post(`https://graph.facebook.com/v18.0/${account.accountId}/photos`, form, {
                headers: form.getHeaders(),
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
              });
              return res.data.id as string;
            }
            if (!/^https?:\/\//.test(url)) {
              throw new BadRequestException('Media URL must be a valid HTTP/HTTPS URL accessible by Facebook');
            }
            const res = await axios.post(`https://graph.facebook.com/v18.0/${account.accountId}/photos`, {
              url,
              published: false,
              access_token: account.accessToken,
            });
            return res.data.id as string;
          }),
        );
        const response = await axios.post(`https://graph.facebook.com/v18.0/${account.accountId}/feed`, {
          message: content,
          attached_media: photoIds.map((id) => ({ media_fbid: id })),
          access_token: account.accessToken,
        });
        return response.data;
      }

      if (mediaUrls && mediaUrls.length > 0) {
        console.log('[Facebook] Posting with media...');
        console.log('[Facebook] Media URL:', mediaUrls[0]);

        const mediaUrl = mediaUrls[0];

        // Anything Facebook cannot fetch itself (localhost, a LAN address) has to
        // be uploaded as a file instead of handed over as a URL.
        const localFilePath = this.resolveLocalMediaPath(mediaUrl);

        // Determine if this is a video or image based on URL or file extension
        const isVideo = mediaUrl.match(/\.(mp4|mov|avi|wmv|flv|webm)(\?|$)/i);

        if (localFilePath) {
          console.log('[Facebook] Media is not publicly reachable, uploading the file directly...');
          console.log('[Facebook] Local file path:', localFilePath);

          // Check if file exists
          if (!fs.existsSync(localFilePath)) {
            throw new BadRequestException(`Media file not found: ${localFilePath}`);
          }

          // Create form data and upload file directly
          const formData = new FormData();
          formData.append('access_token', account.accessToken);

          if (isVideo) {
            console.log('[Facebook] Uploading video file...');
            formData.append('description', content);
            formData.append('source', fs.createReadStream(localFilePath));

            const response = await axios.post(
              `https://graph.facebook.com/v18.0/${account.accountId}/videos`,
              formData,
              {
                headers: formData.getHeaders(),
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
              },
            );
            return response.data;
          } else {
            console.log('[Facebook] Uploading image file...');
            formData.append('caption', content);
            formData.append('source', fs.createReadStream(localFilePath));

            const response = await axios.post(
              `https://graph.facebook.com/v18.0/${account.accountId}/photos`,
              formData,
              {
                headers: formData.getHeaders(),
              },
            );
            return response.data;
          }
        } else {
          // For external URLs, use URL-based upload
          console.log('[Facebook] Using external URL...');

          if (!mediaUrl.startsWith('http://') && !mediaUrl.startsWith('https://')) {
            throw new BadRequestException('Media URL must be a valid HTTP/HTTPS URL accessible by Facebook');
          }

          if (isVideo) {
            console.log('[Facebook] Posting video URL...');
            const response = await axios.post(
              `https://graph.facebook.com/v18.0/${account.accountId}/videos`,
              {
                file_url: mediaUrl,
                description: content,
                access_token: account.accessToken,
              },
            );
            return response.data;
          } else {
            console.log('[Facebook] Posting image URL...');
            const response = await axios.post(
              `https://graph.facebook.com/v18.0/${account.accountId}/photos`,
              {
                url: mediaUrl,
                caption: content,
                access_token: account.accessToken,
              },
            );
            return response.data;
          }
        }
      } else {
        // Text-only post
        console.log('[Facebook] Posting text-only status...');
        const response = await axios.post(
          `https://graph.facebook.com/v18.0/${account.accountId}/feed`,
          {
            message: content,
            access_token: account.accessToken,
          },
        );
        return response.data;
      }
    } catch (error) {
      console.error('[Facebook] Posting error:', error.response?.data || getErrorMessage(error));
      throw new BadRequestException(`Facebook posting failed: ${error.response?.data?.error?.message || getErrorMessage(error)}`);
    }
  }

  async postToInstagram(
    accountId: string,
    content: string,
    mediaUrl: string | string[],
    organizationId?: string,
    isStory = false,
    coverUrl?: string,
  ): Promise<any> {
    const account = await this.socialAccountRepository.findOne({
      where: { id: accountId },
    });

    if (!account) {
      throw new NotFoundException('Social account not found');
    }

    try {
      // Instagram Login tokens are Instagram-scoped, so this must go through
      // graph.instagram.com. The helper handles container creation, the transcode
      // wait (videos are not publishable immediately) and the real permalink.
      const mediaUrls = Array.isArray(mediaUrl) ? mediaUrl : [mediaUrl].filter(Boolean);

      const { mediaId, permalink } = await publishToInstagram(
        account.accountId,
        mediaUrls,
        content,
        account.accessToken,
        // Without this the STORIES branch in the adapter was unreachable and a
        // story silently published to the feed.
        { isStory, coverUrl },
      );

      return { id: mediaId, permalink };
    } catch (error) {
      throw new BadRequestException(`Instagram posting failed: ${error.response?.data?.error?.message || getErrorMessage(error)}`);
    }
  }

  async postToTwitter(
    accountId: string,
    content: string,
    mediaUrls?: string[],
    organizationId?: string,
  ): Promise<any> {
    let account = await this.socialAccountRepository.findOne({
      where: { id: accountId },
    });

    if (!account) {
      throw new NotFoundException('Social account not found');
    }

    // X refresh tokens are single-use. Refreshing here without OAuthTokenService's
    // cross-process lock raced the analytics/inbox syncs: one side spent the token,
    // the other was refused ("Value passed for the token was invalid") and the
    // account was flagged for reconnecting. ensureFreshToken goes through that lock.
    account = await this.ensureFreshToken(account);
    if (account.tokenExpiresAt && account.tokenExpiresAt < new Date()) {
      throw new BadRequestException(
        account.reconnectReason || 'Twitter access token expired. Please reconnect your account.',
      );
    }

    const axios = require('axios');
    const FormData = require('form-data');
    const path = require('path');

    try {
      let mediaIds: string[] | undefined;

      // If images are provided, upload them first and collect media IDs
      if (mediaUrls && mediaUrls.length > 0) {
        mediaIds = [];
        // X takes four per post; the composer says extras are dropped, so drop them.
        for (const url of mediaUrls.slice(0, 4)) {
          try {
            const mediaId = await this.uploadTwitterMediaV2(account.accessToken, url);
            mediaIds.push(mediaId);
          } catch (uploadErr) {
            // If any upload fails, surface a clear error for Twitter
            throw new BadRequestException(`Twitter media upload failed for ${url}: ${uploadErr.message}`);
          }
        }
      }

      const tweetBody: any = { text: content };
      console.log('mediaIds', mediaIds, typeof mediaIds);
      if (mediaIds && mediaIds.length > 0) {
        tweetBody.media = { media_ids: mediaIds };
      }

     setTimeout(async () => {
      const response = await axios.post(
        'https://api.x.com/2/tweets',
        tweetBody,
        {
          headers: {
            'Authorization': `Bearer ${account.accessToken}`,
            'Content-Type': 'application/json',
          },
        },
      );
      return response.data;
    }, 80000); // 80 seconds delay
    } catch (error) {
      console.error('Twitter posting error:', error.response?.data || getErrorMessage(error));
      throw new BadRequestException(`Twitter posting failed: ${error.response?.data?.detail || getErrorMessage(error)}`);
    }
  }

  // Helper: Upload media to X API v2 using single endpoint + command params (INIT/APPEND/FINALIZE/STATUS)
  private async uploadTwitterMediaV2(accessToken: string, mediaUrl: string): Promise<string> {
    const axios = require('axios');
    const FormData = require('form-data');

    // 1) Download media to buffer
    let response;
    try {
      const mediaHeaders: any = {};
      const bearer = this.configService.get('MEDIA_FETCH_BEARER');
      if (bearer) mediaHeaders['Authorization'] = `Bearer ${bearer}`;
      response = await axios.get(mediaUrl, { ...publicFetchOptions(mediaUrl),  responseType: 'arraybuffer', headers: mediaHeaders });

    } catch (err) {
      const status = err.response?.status;
      console.error('[Twitter] Failed to fetch media:', mediaUrl, 'status:', status);
      throw new Error(`Failed to fetch media (${status || 'unknown'}): ${mediaUrl}`);
    }
    const buffer: Buffer = Buffer.from(response.data);
    const contentType: string = response.headers['content-type'] || this.detectMimeFromUrl(mediaUrl) || 'application/octet-stream';
    // Normalize media_type token expected by X (e.g., 'png', 'jpeg', 'gif', 'mp4')
    const extFromUrl = (mediaUrl.split('?')[0].split('#')[0].split('.').pop() || '').toLowerCase();
    const mediaTypeToken = (() => {
      if (extFromUrl) {
        if (['png','jpeg','jpg','gif','webp','mp4','mov'].includes(extFromUrl)) {
          return extFromUrl === 'jpg' ? 'jpeg' : extFromUrl;
        }
      }
      if (contentType.startsWith('image/')) {
        const t = contentType.split('/')[1];
        return t === 'jpg' ? 'jpeg' : t;
      }
      if (contentType.startsWith('video/')) {
        return contentType.split('/')[1];
      }
      return 'png';
    })();

    // v2 dedicated endpoints on api.x.com
    const INIT_URL = 'https://api.x.com/2/media/upload/initialize';
    const APPEND_URL = (id: string) => `https://api.x.com/2/media/upload/${id}/append`;
    const FINALIZE_URL = (id: string) => `https://api.x.com/2/media/upload/${id}/finalize`;
    const STATUS_URL = (id: string) => `https://api.x.com/2/media/upload/${id}`;

    // 2) Initialize via JSON
    let mediaId: string;
    try {
      const mediaCategory = contentType.startsWith('video/') ? 'tweet_video' : 'tweet_image';
      const initBody = {
        media_type: contentType.startsWith('image/') || contentType.startsWith('video/') ? contentType : `image/${mediaTypeToken}`,
        media_category: mediaCategory,
        total_bytes: buffer.byteLength,
      };
      console.log('[Twitter] INIT body', initBody);
      const initResp = await axios.post(INIT_URL, initBody, {
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      });
      console.log('[Twitter] INIT response', initResp.data);
      mediaId = initResp.data?.data?.media_id || initResp.data?.media_id || initResp.data?.data?.id;
      console.log({mediaId})
      if (!mediaId) throw new Error('Missing media id from initialize response');
    } catch (err) {
      console.error('[Twitter] INIT error', err.response?.data);
      const data = err.response?.data;
      const detail = data?.detail || data?.error || data?.errors?.[0]?.message || err.message;
      throw new Error(`INIT failed: ${detail}`);
    }
    console.log({mediaId})
    // 3) Append chunks via multipart/form-data
    const CHUNK_SIZE = Math.min(2 * 1024 * 1024, buffer.length); // 2MB or smaller
    let segmentIndex = 0;
    for (let i = 0; i < buffer.length; i += CHUNK_SIZE) {
      const chunk = buffer.subarray(i, Math.min(i + CHUNK_SIZE, buffer.length));
      const form = new FormData();
      form.append('segment_index', String(segmentIndex));
      form.append('media', chunk, { filename: `chunk-${segmentIndex}` });
      try {
        await axios.post(APPEND_URL(mediaId), form, {
          headers: { Authorization: `Bearer ${accessToken}`, ...form.getHeaders() },
          maxContentLength: Infinity,
          maxBodyLength: Infinity,
        });
      } catch (err) {
        const data = err.response?.data;
        console.error('[Twitter] APPEND error', data);
        const detail = data?.detail || data?.error || data?.errors?.[0]?.message || err.message;
        throw new Error(`APPEND failed at segment ${segmentIndex}: ${detail}`);
      }
      segmentIndex++;
    }

    // 4) Finalize (empty body)
    console.log({mediaId})
    try {
      await axios.post(FINALIZE_URL(mediaId), null, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
    } catch (err) {
      const data = err.response?.data;
      console.error('[Twitter] FINALIZE error', data);
      const detail = data?.detail || data?.error || data?.errors?.[0]?.message || err.message;
      throw new Error(`FINALIZE failed: ${detail}`);
    }

    // 5) Status polling via GET
    const maxWaitMs = 300000; // 5 minutes max wait
    const intervalMs = 1000;
    // let waited = 0;
    // while (waited < maxWaitMs) {
    //   try {
    //     const statusResp = await axios.get(STATUS_URL(mediaId), {
    //       headers: { Authorization: `Bearer ${accessToken}` },
    //     });
    //     const processingInfo = statusResp.data?.data?.processing_info;
    //     const state = processingInfo?.state || statusResp.data?.data?.state;
    //     if (processingInfo) {
    //       console.log('[Twitter] STATUS processing_info', processingInfo);
    //     }
    //     if (!state || state === 'succeeded') break;
    //     if (state === 'failed') {
    //       const errMsg = processingInfo?.error?.message || 'processing failed';
    //       throw new Error(errMsg);
    //     }
    //   } catch (err) {
    //     const data = err.response?.data;
    //     console.error('[Twitter] STATUS error', data);
    //     const detail = data?.detail || data?.error || data?.errors?.[0]?.message || err.message;
    //     throw new Error(`STATUS failed: ${detail}`);
    //   }
    //   await new Promise(r => setTimeout(r, intervalMs));
    //   waited += intervalMs;
    // }
    // if (waited >= maxWaitMs) {
    //   throw new Error('Media processing timed out');
    // }

    return mediaId;
  }

  // Fallback MIME detection from URL extension
  private detectMimeFromUrl(url: string): string | null {
    try {
      const ext = (url.split('?')[0].split('#')[0].split('.').pop() || '').toLowerCase();
      if (['jpg', 'jpeg'].includes(ext)) return 'image/jpeg';
      if (ext === 'png') return 'image/png';
      if (ext === 'gif') return 'image/gif';
      if (ext === 'webp') return 'image/webp';
      return null;
    } catch {
      return null;
    }
  }

  async postToLinkedIn(
    accountId: string,
    content: string,
    mediaUrl?: string,
    organizationId?: string,
  ): Promise<any> {
    const account = await this.socialAccountRepository.findOne({
      where: { id: accountId },
    });

    if (!account) {
      throw new NotFoundException('Social account not found');
    }

    const axios = require('axios');

    try {
      const postData: any = {
        author: `urn:li:person:${account.accountId}`,
        lifecycleState: 'PUBLISHED',
        specificContent: {
          'com.linkedin.ugc.ShareContent': {
            shareCommentary: {
              text: content,
            },
            shareMediaCategory: mediaUrl ? 'IMAGE' : 'NONE',
          },
        },
        visibility: {
          'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC',
        },
      };

      if (mediaUrl) {
        postData.specificContent['com.linkedin.ugc.ShareContent'].media = [{
          status: 'READY',
          originalUrl: mediaUrl,
        }];
      }

      const response = await axios.post(
        'https://api.linkedin.com/v2/ugcPosts',
        postData,
        {
          headers: {
            'Authorization': `Bearer ${account.accessToken}`,
            'Content-Type': 'application/json',
            'X-Restli-Protocol-Version': '2.0.0',
          },
        },
      );
      return response.data;
    } catch (error) {
      throw new BadRequestException(`LinkedIn posting failed: ${error.response?.data?.message || getErrorMessage(error)}`);
    }
  }

  async postToYoutube(
    accountId: string,
    content: string,
    mediaUrls?: string[],
    organizationId?: string,
    isShort = false, // Flag to indicate if this is a YouTube Short
    coverUrl?: string,
  ): Promise<any> {
    const account = await this.socialAccountRepository.findOne({
      where: { id: accountId },
    });

    if (!account) {
      throw new NotFoundException('Social account not found');
    }

    // YouTube supports both video uploads and community posts with images
    const mediaUrl = mediaUrls?.[0];
    const hasMedia = mediaUrls && mediaUrls.length > 0;

    // Determine content type
    let isImage = false;
    let isVideo = false;

    if (hasMedia && mediaUrl) {
      isImage = mediaUrl.match(/\.(jpg|jpeg|png|gif|bmp|webp)(\?|#|$)/i) !== null;
      isVideo = mediaUrl.match(/\.(mp4|mov|avi|wmv|flv|webm)(\?|#|$)/i) !== null;
    }

    // For images, we'll create a YouTube Community Post
    // For videos, we'll upload as a regular video
    // For text-only (no media), we'll create a text community post

    // Through OAuthTokenService's lock, like every other refresh (see postToTwitter).
    const fresh = await this.ensureFreshToken(account);
    if (fresh.tokenExpiresAt && fresh.tokenExpiresAt < new Date()) {
      throw new BadRequestException(
        fresh.reconnectReason || 'YouTube access token expired. Please reconnect your account.',
      );
    }

    const axios = require('axios');
    const FormData = require('form-data');
    const fs = require('fs');
    const path = require('path');

    try {
      // CASE 1: Community Post (Image or Text-only)
      if (isImage || (!hasMedia && content)) {
        console.log('[YouTube] Creating Community Post...');
        console.log('[YouTube] Post type:', isImage ? 'Image post' : 'Text-only post');

        // Prepare community post data
        const communityPost: any = {
          snippet: {
            description: content.substring(0, 5000),
          },
        };

        // If there's an image, we need to upload it
        if (isImage && mediaUrl) {
          console.log('[YouTube] Community post with image:', mediaUrl);

          // YouTube Community Posts API endpoint
          // Note: This requires specific YouTube Partner permissions
          // For now, we'll return a helpful message
          throw new BadRequestException(
            'YouTube Community Posts with images require YouTube Partner Program access. ' +
            'Currently, only video uploads are supported. Please use video content for YouTube ' +
            'or consider posting images to Facebook/Instagram instead.'
          );

          // TODO: Implement when partner access is available
          // const response = await axios.post(
          //   'https://www.googleapis.com/youtube/v3/posts',
          //   communityPost,
          //   {
          //     headers: {
          //       'Authorization': `Bearer ${account.accessToken}`,
          //       'Content-Type': 'application/json',
          //     },
          //   }
          // );
        } else {
          // Text-only community post
          console.log('[YouTube] Text-only community post');

          throw new BadRequestException(
            'YouTube requires video content for uploads. ' +
            'Community posts (text/images) require YouTube Partner Program access. ' +
            'Please upload a video file for YouTube.'
          );
        }
      }

      // CASE 2: Video Upload
      if (isVideo && mediaUrl) {
        console.log('[YouTube] Starting video upload process...');
        console.log('[YouTube] Video type:', isShort ? 'YouTube Short' : 'Regular video');
        console.log('[YouTube] Video URL:', mediaUrl);

        // Step 1: Download the video file from the provided URL
        console.log('[YouTube] Downloading video from URL...');
        const videoResponse = await axios.get(mediaUrl, { ...publicFetchOptions(mediaUrl), 
          responseType: 'stream',
        });

        // Extract video title from content (use first non-empty line, sanitized, max 100 chars including #Shorts)
        const firstLine = content
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean) || '';
        const cleanTitle = firstLine.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim() || 'Uploaded via Soocify';
        let title: string;
        if (isShort && !/#shorts\b/i.test(cleanTitle)) {
          const suffix = ' #Shorts';
          const maxBase = 100 - suffix.length;
          const base = cleanTitle.length > maxBase ? `${cleanTitle.substring(0, maxBase - 3)}...` : cleanTitle;
          title = `${base}${suffix}`;
        } else {
          title = cleanTitle.length > 100 ? `${cleanTitle.substring(0, 97)}...` : cleanTitle;
        }

        const description = content.replace(/[<>]/g, '').substring(0, 5000); // YouTube max description is 5000 chars

        console.log('[YouTube] Initiating resumable upload session...');

        // Step 2: Initiate resumable upload
        const metadata: any = {
          snippet: {
            title: title,
            description: description,
            categoryId: '22', // 22 = People & Blogs, change as needed
          },
          status: {
            privacyStatus: 'public', // Can be 'public', 'private', or 'unlisted'
          },
        };

        // For YouTube Shorts, add specific tags
        if (isShort) {
          metadata.snippet.tags = ['Shorts', 'Short', ...(metadata.snippet.tags || [])];
          // YouTube Shorts are automatically categorized based on video duration (60 seconds or less)
          // and aspect ratio (vertical video, 9:16)
          console.log('[YouTube] This video will be treated as a Short based on duration and aspect ratio');
        }

        // Start resumable upload session
        const initResponse = await axios.post(
          'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
          metadata,
          {
            headers: {
              'Authorization': `Bearer ${account.accessToken}`,
              'Content-Type': 'application/json',
              'X-Upload-Content-Type': videoResponse.headers['content-type'] || 'video/*',
            },
          },
        );

        const uploadUrl = initResponse.headers['location'];
        console.log('[YouTube] Upload session created, uploading video...');

        // Step 3: Upload the actual video file
        const uploadResponse = await axios.put(
          uploadUrl,
          videoResponse.data,
          {
            headers: {
              'Content-Type': videoResponse.headers['content-type'] || 'video/*',
            },
            maxContentLength: Infinity,
            maxBodyLength: Infinity,
          },
        );

        console.log('[YouTube] Video uploaded successfully!');
        console.log('[YouTube] Video ID:', uploadResponse.data.id);
        console.log('[YouTube] Video type:', isShort ? 'Short' : 'Regular');

        await setYoutubeThumbnail(uploadResponse.data.id, coverUrl, account.accessToken);

        return {
          ...uploadResponse.data,
          isShort: isShort,
          videoType: isShort ? 'short' : 'video',
        };
      }

      // If we get here, no valid media was provided
      throw new BadRequestException('YouTube requires video content. Please upload a video file.');

    } catch (error) {
      console.error('[YouTube] Upload error:', error.response?.data || getErrorMessage(error));
      if (error instanceof BadRequestException) {
        throw error;
      }
      throw new BadRequestException(`YouTube posting failed: ${error.response?.data?.error?.message || getErrorMessage(error)}`);
    }
  }

  /**
   * Publish a post to a single social account
   * Used by the scheduler service to publish scheduled posts
   */
  async publishPost(
    accountId: string,
    postData: {
      content: string;
      mediaUrls?: string[];
      linkUrl?: string;
      isShort?: boolean;
      /** Publish to the story surface rather than the feed. */
      isStory?: boolean;
      coverUrl?: string;
      coverAtSec?: number;
      tiktok?: Record<string, any>;
      boardId?: string;
      discordChannelId?: string;
    },
  ): Promise<{ platformPostId?: string; result: any }> {
    const account = await this.socialAccountRepository.findOne({
      where: { id: accountId },
    });

    if (!account) {
      throw new NotFoundException('Social account not found');
    }

    // Nothing goes out for an organization still awaiting platform review.
    await this.publishGate.assertCanPublish(account.organizationId);

    let result;
    switch (account.platform) {
      case 'facebook':
        result = await this.postToFacebook(accountId, postData.content, postData.mediaUrls, account.organizationId, postData.isStory);
        break;
      case 'instagram':
        if (!postData.mediaUrls || postData.mediaUrls.length === 0) {
          throw new BadRequestException('Instagram requires an image URL');
        }
        result = await this.postToInstagram(accountId, postData.content, postData.mediaUrls, account.organizationId, postData.isStory, postData.coverUrl);
        break;
      case 'twitter':
        result = await this.postToTwitter(accountId, postData.content, postData.mediaUrls, account.organizationId);
        break;
      case 'linkedin':
        result = await this.postToLinkedIn(accountId, postData.content, postData.mediaUrls?.[0], account.organizationId);
        break;
      case 'youtube':
        result = await this.postToYoutube(accountId, postData.content, postData.mediaUrls, account.organizationId, postData.isShort, postData.coverUrl);
        break;
      case 'tiktok':
      case 'threads':
      case 'bluesky':
      case 'mastodon':
      case 'pinterest':
      case 'google_business':
      case 'discord':
        result = await this.postViaAdapter(account, postData.content, postData.mediaUrls, {
          title: (postData as any).title,
          linkUrl: (postData as any).linkUrl,
          isShort: postData.isShort,
          coverUrl: postData.coverUrl,
          coverAtSec: postData.coverAtSec,
          tiktok: postData.tiktok,
          boardId: postData.boardId,
          discordChannelId: postData.discordChannelId,
        });
        break;
      default:
        throw new BadRequestException(`Platform ${account.platform} not supported yet`);
    }

    // Extract platform post ID from result if available
    let platformPostId: string | undefined;
    if (result && typeof result === 'object') {
      platformPostId = result.id || result.postId || result.data?.id;
    }

    return {
      platformPostId,
      result,
    };
  }

  /**
   * Publish through the platform adapter.
   *
   * Channels added after the original five are served by their adapter rather than a
   * bespoke postToX method, so posting, token refresh and analytics all share one
   * implementation per platform.
   */
  private async postViaAdapter(
    account: SocialAccount,
    content: string,
    mediaUrls?: string[],
    extra: {
      title?: string;
      linkUrl?: string;
      isShort?: boolean;
      coverUrl?: string;
      coverAtSec?: number;
      tiktok?: Record<string, any>;
      boardId?: string;
      discordChannelId?: string;
    } = {},
  ): Promise<any> {
    const adapter = this.platformAdapterFactory.getAdapter(account.platform);

    const result = await adapter.post(account, {
      // Instagram and TikTok refuse more than five hashtags; the scheduler reaches
      // the platform through here, so this is where its captions are fitted.
      content: fitHashtagsToPlatform(account.platform, content),
      mediaUrls,
      title: extra.title,
      linkUrl: extra.linkUrl,
      isShort: extra.isShort,
      coverUrl: extra.coverUrl,
      coverAtSec: extra.coverAtSec,
      tiktok: extra.tiktok,
      boardId: extra.boardId,
      discordChannelId: extra.discordChannelId,
    });

    if (!result.success) {
      throw new BadRequestException(
        `${account.platform} posting failed: ${result.error || 'unknown error'}`,
      );
    }

    return { id: result.platformPostId, url: result.url, ...result.metadata };
  }

  async postToMultiplePlatforms(
    accountIds: string[],
    content: string,
    mediaUrls?: string[],
    organizationId?: string,
    isShort?: boolean, // YouTube Shorts / Instagram Reels flag
  ): Promise<any[]> {
    if (!organizationId) {
      throw new BadRequestException('Organization context is required to publish.');
    }
    await this.publishGate.assertCanPublish(organizationId);

    const results = [];

    for (const accountId of accountIds) {
      const account = await this.socialAccountRepository.findOne({
        where: { id: accountId, organizationId },
      });

      if (!account) {
        results.push({
          accountId,
          success: false,
          error: 'Account not found',
        });
        continue;
      }

      try {
        let result;
        switch (account.platform) {
          case 'facebook':
            result = await this.postToFacebook(accountId, content, mediaUrls, organizationId);
            break;
          case 'instagram':
            if (!mediaUrls || mediaUrls.length === 0) {
              throw new BadRequestException('Instagram requires an image URL. Please attach an image.');
            }
            result = await this.postToInstagram(accountId, content, mediaUrls, organizationId);
            break;
          case 'twitter':
            result = await this.postToTwitter(accountId, content, mediaUrls, organizationId);
            break;
          case 'linkedin':
            result = await this.postToLinkedIn(accountId, content, mediaUrls?.[0], organizationId);
            break;
          case 'youtube':
            result = await this.postToYoutube(accountId, content, mediaUrls, organizationId, isShort);
            break;
          case 'tiktok':
          case 'threads':
          case 'bluesky':
          case 'mastodon':
          case 'pinterest':
          case 'google_business':
            result = await this.postViaAdapter(account, content, mediaUrls, { isShort });
            break;
          default:
            throw new BadRequestException(`Platform ${account.platform} not supported yet`);
        }

        results.push({
          accountId,
          platform: account.platform,
          success: true,
          result,
        });
      } catch (error) {
        results.push({
          accountId,
          platform: account.platform,
          success: false,
          error: getErrorMessage(error),
        });
      }
    }

    return results;
  }
  /**
   * Fetch posts from platform and sync to database with analytics
   */
  async syncPlatformPosts(accountId: string, organizationId: string, days = 30, userId?: string) {
    const account = await this.getAccount(accountId, organizationId);

    // Never import further back than the plan lets them read. Without this a
    // seven-day plan could pull a year of history: platform API calls spent on
    // posts the customer is then refused when they try to look at them.
    const { analyticsDays } = await this.limitsService.getAnalyticsWindow(organizationId);
    if (analyticsDays !== -1 && days > analyticsDays) {
      days = analyticsDays;
    }

    this.logger.log(`[Sync Posts] Fetching posts from ${account.platform} for account ${accountId} (last ${days} days)`);

    const startedAt = Date.now();

    try {
      let platformPosts;

      switch (account.platform) {
        case 'facebook':
          platformPosts = await this.fetchFacebookPosts(account, days);
          break;
        case 'instagram':
          platformPosts = await this.fetchInstagramPosts(account, days);
          break;
        case 'twitter':
          platformPosts = await this.fetchTwitterPosts(account, days);
          break;
        case 'linkedin':
          platformPosts = await this.fetchLinkedInPosts(account, days);
          break;
        default:
          // Every remaining platform has an adapter that knows how to page its own
          // timeline; its posts are mapped onto the shape importPlatformPosts persists.
          platformPosts = await this.fetchPostsViaAdapter(account, days);
          break;
      }

      // Import posts to database
      const importedPosts = await this.importPlatformPosts(account, platformPosts, userId);

      this.logger.log(`[Sync Posts] Successfully synced ${importedPosts.length} posts from ${account.platform}`);

      await this.syncLogs.record({
        organizationId,
        socialAccountId: account.id,
        platform: account.platform,
        operation: SyncOperation.POSTS,
        status: SyncStatus.SUCCESS,
        // What was actually taken in, not what came back: a timeline of fifty posts
        // that were all already stored is a successful run that imported nothing.
        items: importedPosts.length,
        trigger: userId ? SyncTrigger.USER : SyncTrigger.SYSTEM,
        triggeredByUserId: userId || null,
        durationMs: Date.now() - startedAt,
      });

      return {
        success: true,
        platform: account.platform,
        accountId: accountId,
        postsFound: platformPosts.length,
        postsImported: importedPosts.length,
        posts: importedPosts,
      };
    } catch (error) {
      this.logger.error(`[Sync Posts] Failed to sync posts from ${account.platform}:`, getErrorMessage(error));

      await this.syncLogs.record({
        organizationId,
        socialAccountId: account.id,
        platform: account.platform,
        operation: SyncOperation.POSTS,
        status: SyncStatus.FAILED,
        error,
        trigger: userId ? SyncTrigger.USER : SyncTrigger.SYSTEM,
        triggeredByUserId: userId || null,
        durationMs: Date.now() - startedAt,
      });

      throw error;
    }
  }

  /**
   * Validate that we have a Page Access Token (not User Access Token)
   * Facebook's new Pages experience requires Page-specific tokens
   */
  private async validateFacebookPageToken(accessToken: string, pageId: string): Promise<void> {
    const axios = require('axios');

    try {
      // Debug: Check what type of token this is
      const debugResponse = await axios.get(
        `https://graph.facebook.com/v18.0/debug_token`,
        {
          params: {
            input_token: accessToken,
            access_token: accessToken,
          },
        }
      );

      const tokenData = debugResponse.data.data;
      const tokenType = tokenData.type;
      const tokenPageId = tokenData.profile_id;

      this.logger.log(`[Facebook Token Debug] Type: ${tokenType}, Page ID: ${tokenPageId}, Expected: ${pageId}`);

      if (tokenType !== 'PAGE') {
        throw new BadRequestException(
          `Invalid token type. Expected PAGE token but got ${tokenType} token. ` +
          `Please disconnect and reconnect your Facebook page to get a valid Page Access Token. ` +
          `Error Code: 2069032 - User Access Token is not supported for new Pages experience.`
        );
      }

      if (tokenPageId !== pageId) {
        this.logger.warn(`[Facebook] Token is for page ${tokenPageId} but trying to access ${pageId}`);
      }
    } catch (error) {
      // If debug_token call fails, we might not have permissions to check
      // Let the actual API call fail with its own error
      if (error instanceof BadRequestException) {
        throw error;
      }
      this.logger.warn(`[Facebook] Could not validate token type: ${getErrorMessage(error)}`);
    }
  }

  /**
   * Fetch Facebook Page posts with insights
   */
  /**
   * Read a Facebook post's insights, degrading rather than failing.
   *
   * Two things make this fragile: Graph errors the entire request when one metric does
   * not apply to the post type, and the whole endpoint 400s without read_insights. Both
   * used to surface as silently-zero analytics, so the failure is logged with Graph's
   * own message.
   */
  /**
   * Metrics Graph accepted on this deployment, discovered at runtime.
   *
   * Meta retires post insight metrics without warning and the valid set differs by API
   * version, so a hardcoded list goes stale and takes every metric down with it — one
   * bad name fails the whole request with error #100. Probing once and remembering the
   * survivors means a deprecation costs that single metric instead of all of them.
   */
  private facebookInsightMetrics: string[] | null = null;

  private static readonly FACEBOOK_CANDIDATE_METRICS = [
    'post_impressions',
    'post_impressions_unique',
    'post_engaged_users',
    'post_reactions_by_type_total',
    // Meta retired post_engaged_users; this is what still reports interactions,
    // as a breakdown by kind.
    'post_activity_by_action_type',
    'post_clicks',
    'post_video_views',
  ];

  /**
   * Find which candidate metrics this API version still accepts, one at a time.
   *
   * Costs one request per metric, but only once per process — after that every post uses
   * the known-good set in a single call.
   */
  private async discoverFacebookMetrics(postId: string, accessToken: string): Promise<string[]> {
    const axios = require('axios');
    const supported: string[] = [];

    for (const metric of SocialAccountsService.FACEBOOK_CANDIDATE_METRICS) {
      try {
        await axios.get(`https://graph.facebook.com/v18.0/${postId}/insights`, {
          params: { access_token: accessToken, metric },
        });
        supported.push(metric);
      } catch (error) {
        const graphError = error.response?.data?.error;

        // A permissions or token problem affects every metric equally, so probing the
        // rest would just repeat the same failure.
        if (graphError?.code === 190 || graphError?.type === 'OAuthException') {
          this.logger.warn(
            `[Facebook] Insights unavailable: ${graphError.message}. Reconnect the Page ` +
              `so the token carries read_insights.`,
          );
          return [];
        }

        this.logger.log(`[Facebook] Metric "${metric}" not available on this API version`);
      }
    }

    if (supported.length > 0) {
      this.logger.log(`[Facebook] Using insight metrics: ${supported.join(', ')}`);
    } else {
      this.logger.warn(
        `[Facebook] No insight metrics accepted. Engagement still comes from the post ` +
          `object (reactions, comments, shares); impressions and reach will read zero.`,
      );
    }

    return supported;
  }

  /**
   * Read a Facebook post's insights.
   *
   * Graph rejects the whole request when a single metric is invalid, so the usable set is
   * discovered once and reused. Failures are logged with Graph's own message rather than
   * a generic one, because "invalid metric" and "missing permission" need opposite fixes.
   */
  private async fetchFacebookPostInsights(postId: string, accessToken: string): Promise<any[]> {
    const axios = require('axios');

    if (this.facebookInsightMetrics === null) {
      this.facebookInsightMetrics = await this.discoverFacebookMetrics(postId, accessToken);
    }

    if (this.facebookInsightMetrics.length === 0) {
      return [];
    }

    try {
      const response = await axios.get(`https://graph.facebook.com/v18.0/${postId}/insights`, {
        params: { access_token: accessToken, metric: this.facebookInsightMetrics.join(',') },
      });
      return response.data.data || [];
    } catch (error) {
      const graphError = error.response?.data?.error;

      // A metric can be valid for one post type and not another — post_video_views on a
      // photo, for instance. Re-probe so the set narrows to what this Page can report.
      if (graphError?.code === 100) {
        this.logger.log(`[Facebook] Metric set rejected for post ${postId}, re-probing`);
        this.facebookInsightMetrics = await this.discoverFacebookMetrics(postId, accessToken);

        if (this.facebookInsightMetrics.length > 0) {
          return this.fetchFacebookPostInsights(postId, accessToken);
        }

        return [];
      }

      this.logger.warn(
        `[Facebook] No insights for post ${postId}: ${graphError?.message || getErrorMessage(error)}`,
      );
      return [];
    }
  }

  /**
   * Pull the real media out of a Facebook post's attachments.
   *
   * `full_picture` is only ever a still preview - on a video post it is the poster
   * frame, never something playable - so the playable source is taken from
   * `attachments.data[].media.source` and the preview kept separately as the
   * thumbnail. Albums expose their items as `subattachments`.
   */
  /**
   * Decide whether a media URL points at this server rather than somewhere the
   * platform can reach, and if so resolve it to a file on disk.
   *
   * Platforms fetch URL-based media from their own servers, so anything on
   * localhost or a private network (a LAN IP during development, for instance)
   * has to be uploaded as a file instead. Returns null for URLs the platform can
   * fetch itself.
   */
  /** Refuse an OAuth link for a workspace (or client) the caller does not belong to. */
  async assertCanConnectTo(user: { id: string; organizationId: string; role?: string }, organizationId: string, clientId?: string): Promise<void> {
    const manager = this.socialAccountRepository.manager;
    if (user.role !== 'super_admin' && organizationId !== user.organizationId) {
      const [member] = await manager.query(
        `SELECT 1 FROM organization_members
          WHERE user_id = $1 AND organization_id = $2 AND is_active = true AND status = 'accepted' LIMIT 1`,
        [user.id, organizationId],
      );
      if (!member) throw new ForbiddenException('You can only connect accounts to your own workspace.');
    }
    if (clientId && clientId.trim()) {
      const [client] = await manager.query(
        `SELECT 1 FROM clients WHERE id::text = $1 AND organization_id = $2 LIMIT 1`,
        [clientId.trim(), organizationId],
      );
      if (!client) throw new ForbiddenException('That client is not part of this workspace.');
    }
  }

  private oauthStateKey(): Buffer {
    const secret = this.configService.get<string>('auth.jwt.secret') || process.env.JWT_SECRET || '';
    return nodeCrypto.createHash('sha256').update(`oauth-state:${secret}`).digest();
  }

  private signOAuthState(payload: string): string {
    return nodeCrypto.createHmac('sha256', this.oauthStateKey()).update(payload).digest('base64url');
  }

  /** The state a callback came back with, only if this server issued it in the last hour. */
  private readOAuthState(state: string): any {
    const fail = () => new BadRequestException('This connection link is invalid or has expired. Start connecting again.');
    const [payload, sig] = String(state || '').split('.');
    if (!payload || !sig) throw fail();
    const expected = Buffer.from(this.signOAuthState(payload), 'base64url');
    const given = Buffer.from(sig, 'base64url');
    if (given.length !== expected.length || !nodeCrypto.timingSafeEqual(given, expected)) throw fail();
    let data: any;
    try {
      data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      throw fail();
    }
    if (!data?.organizationId || typeof data.timestamp !== 'number' || Date.now() - data.timestamp > 60 * 60 * 1000) {
      throw fail();
    }
    return data;
  }

  private resolveLocalMediaPath(mediaUrl: string): string | null {
    const path = require('path');

    // A blank UPLOAD_DIR in .env is a set key, so ConfigService returns '' rather than
    // the default and every resolved path would be relative to the process root.
    const configuredDir = (this.configService.get<string>('UPLOAD_DIR') || '').trim();
    const uploadDir = configuredDir || path.join(process.cwd(), 'uploads');
    // mediaUrls come straight from users (and MCP clients), so a local path must
    // stay inside the upload folder: "/media/files/../../.env", "/etc/passwd" or
    // "file:///..." would otherwise read any file the server can see.
    const root = path.resolve(uploadDir);
    const toUploadPath = (url: string) => {
      const match = url.match(/\/media\/files\/(.+?)(?:\?|$)/);
      if (!match) return null;
      let relative: string;
      try {
        relative = decodeURIComponent(match[1]);
      } catch {
        return null;
      }
      const resolved = path.resolve(root, relative);
      return resolved.startsWith(root + path.sep) ? resolved : null;
    };
    const notUploaded = () =>
      new BadRequestException('Media must be an uploaded file or a public HTTP/HTTPS URL.');

    if (mediaUrl.startsWith('file:')) {
      throw notUploaded();
    }

    // A bare path is an upload URL without its host; nothing else on disk is allowed.
    if (mediaUrl.startsWith('/')) {
      const local = toUploadPath(mediaUrl);
      if (!local) throw notUploaded();
      return local;
    }

    let hostname: string;
    try {
      hostname = new URL(mediaUrl).hostname;
    } catch {
      return null;
    }

    const isPrivateHost =
      hostname === 'localhost' ||
      hostname === '::1' ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.localhost') ||
      /^127\./.test(hostname) ||
      /^10\./.test(hostname) ||
      /^192\.168\./.test(hostname) ||
      /^169\.254\./.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname);

    if (!isPrivateHost) {
      return null;
    }

    const localPath = toUploadPath(mediaUrl);
    if (!localPath) {
      throw new BadRequestException(
        `Media at ${mediaUrl} is on a private network and is not an uploaded file, ` +
          'so the platform cannot fetch it. Host the media somewhere publicly reachable.',
      );
    }

    return localPath;
  }

  private extractFacebookMedia(post: any): {
    mediaUrls: string[];
    thumbnailUrl?: string;
    contentType: string;
  } {
    const attachment = post.attachments?.data?.[0];
    const items = attachment?.subattachments?.data?.length
      ? attachment.subattachments.data
      : attachment
        ? [attachment]
        : [];

    // media.source is the video file; media.image.src is the still for either kind.
    const mediaUrls: string[] = items
      .map((item: any) => item?.media?.source || item?.media?.image?.src)
      .filter(Boolean);

    const isVideo = items.some(
      (item: any) => item?.media?.source || item?.media_type === 'video' || item?.type?.includes('video'),
    );

    let contentType: string = ContentType.TEXT;
    if (mediaUrls.length > 1) {
      contentType = ContentType.CAROUSEL;
    } else if (isVideo) {
      contentType = ContentType.VIDEO;
    } else if (mediaUrls.length === 1) {
      contentType = ContentType.IMAGE;
    }

    if (!mediaUrls.length && post.full_picture) {
      // No usable attachment, but the post still has a picture worth showing.
      return { mediaUrls: [post.full_picture], contentType: ContentType.IMAGE };
    }

    const thumbnailUrl = items[0]?.media?.image?.src || post.full_picture || undefined;

    return {
      mediaUrls,
      // A still is only worth storing when it is not already the media itself.
      thumbnailUrl: thumbnailUrl && !mediaUrls.includes(thumbnailUrl) ? thumbnailUrl : undefined,
      contentType,
    };
  }

  private async fetchFacebookPosts(account: SocialAccount, days: number) {
    const axios = require('axios');
    const since = Math.floor(Date.now() / 1000) - (days * 24 * 60 * 60);

    try {
      // Verify we have a Page Access Token (not User Access Token)
      await this.validateFacebookPageToken(account.accessToken, account.accountId);

      /**
       * Read the Page's posts a page at a time.
       *
       * Asking for 100 posts with attachments, comment summaries and reaction
       * summaries attached is enough work for Graph to refuse the request outright
       * with error #1 — "please reduce the amount of data you're asking for" — and
       * the whole sync failed with it. Smaller pages, followed through `paging`,
       * fetch the same window in requests Graph will actually serve, and a refusal
       * halves the page size and retries rather than giving up.
       */
      const FIELDS =
        'id,message,created_time,full_picture,permalink_url,attachments{media_type,type,url,media,subattachments},shares,comments.summary(true),reactions.summary(true)';

      const rawPosts: any[] = [];
      let pageSize = 25;
      let nextUrl: string | null = null;
      const MAX_PAGES = 20; // 500 posts, far beyond any window we ask for

      for (let page = 0; page < MAX_PAGES; page += 1) {
        let response: any;

        try {
          response = nextUrl
            ? await axios.get(nextUrl)
            : await axios.get(`https://graph.facebook.com/v18.0/${account.accountId}/posts`, {
                params: {
                  access_token: account.accessToken,
                  fields: FIELDS,
                  since,
                  limit: pageSize,
                },
              });
        } catch (error: any) {
          const graphError = error.response?.data?.error;

          // Code 1 with this message is Graph asking for a smaller bite, not a
          // failure: shrink the page and try the same position again.
          if (graphError?.code === 1 && pageSize > 5) {
            pageSize = Math.max(5, Math.floor(pageSize / 2));
            nextUrl = null;
            this.logger.warn(
              `[Facebook] Graph refused the page size; retrying with ${pageSize} posts per page`,
            );
            continue;
          }
          throw error;
        }

        const items = response.data?.data || [];
        rawPosts.push(...items);

        nextUrl = response.data?.paging?.next || null;
        if (!nextUrl || !items.length) break;
      }

      const posts = [];

      for (const post of rawPosts) {
        try {
          // Get insights for each post (impressions, reach, engagement, clicks).
          // Graph rejects the whole request if a single metric does not apply to the
          // post — post_video_views on a photo, for instance — so the video metric is
          // dropped and the call retried rather than losing every number.
          const insights = await this.fetchFacebookPostInsights(post.id, account.accessToken);

          // Get counts from post object
          const commentCount = post.comments?.summary?.total_count || 0;
          const shareCount = post.shares?.count || 0;
          const reactionCount = post.reactions?.summary?.total_count || 0;

          // Engagement is what the Page reports when read_insights is granted, and
          // otherwise what the post object itself already tells us. Storing a bare 0
          // beside 54 likes was the wrong answer twice over: it is not zero, and the
          // engagement rate built on it read 0.00%.
          const reportedEngagement = (() => {
            const engaged = insights.find((i: any) => i.name === 'post_engaged_users')?.values?.[0]
              ?.value;
            if (engaged) return Number(engaged);

            // The breakdown that replaced it: { like: 1, comment: 2, share: 0 }.
            const activity =
              insights.find((i: any) => i.name === 'post_activity_by_action_type')?.values?.[0]
                ?.value || {};
            const total = Object.values(activity).reduce(
              (sum: number, value: any) => sum + Number(value || 0),
              0,
            );
            return total;
          })();

          const analytics = {
            impressions: insights.find((i: any) => i.name === 'post_impressions')?.values?.[0]?.value || 0,
            reach: insights.find((i: any) => i.name === 'post_impressions_unique')?.values?.[0]?.value || 0,
            engagement: reportedEngagement || reactionCount + commentCount + shareCount,
            clicks: insights.find((i: any) => i.name === 'post_clicks')?.values?.[0]?.value || 0,
            likes: reactionCount,
            comments: commentCount,
            shares: shareCount,
            saves: 0, // Facebook doesn't provide saves in public API
            videoViews: insights.find((i: any) => i.name === 'post_video_views')?.values?.[0]?.value || 0,
          };

          // If we have reactions breakdown, use it for more accurate like count
          const reactions = insights.find((i: any) => i.name === 'post_reactions_by_type_total')?.values?.[0]?.value || {};
          if (Object.keys(reactions).length > 0) {
            analytics.likes = Object.values(reactions).reduce((sum: number, val: any) => sum + val, 0) as number;
          }

          const media = this.extractFacebookMedia(post);

          posts.push({
            platformPostId: post.id,
            content: post.message || '',
            createdAt: new Date(post.created_time),
            mediaUrls: media.mediaUrls,
            thumbnailUrl: media.thumbnailUrl,
            linkUrl: post.permalink_url,
            contentType: media.contentType,
            analytics,
          });
        } catch (insightError) {
          this.logger.warn(`[Facebook] Could not fetch insights for post ${post.id}:`, getErrorMessage(insightError));
          // Still add the post with basic engagement data from post object (no insights)
          const commentCount = post.comments?.summary?.total_count || 0;
          const shareCount = post.shares?.count || 0;
          const reactionCount = post.reactions?.summary?.total_count || 0;

          const media = this.extractFacebookMedia(post);

          posts.push({
            platformPostId: post.id,
            content: post.message || '',
            createdAt: new Date(post.created_time),
            mediaUrls: media.mediaUrls,
            thumbnailUrl: media.thumbnailUrl,
            linkUrl: post.permalink_url,
            contentType: media.contentType,
            analytics: {
              impressions: 0,
              reach: 0,
              // No insights on this post, but the interactions are still known.
              engagement: reactionCount + commentCount + shareCount,
              clicks: 0,
              likes: reactionCount,
              comments: commentCount,
              shares: shareCount,
              saves: 0,
              videoViews: 0,
            },
          });
        }
      }

      return posts;
    } catch (error) {
      const reason = error.response?.data?.error?.message || getErrorMessage(error);
      this.logger.error('[Facebook] Failed to fetch posts:', error.response?.data || reason);
      throw new BadRequestException(`Failed to fetch Facebook posts: ${reason}`);
    }
  }

  /**
   * Fetch Instagram posts with insights
   */
  private async fetchInstagramPosts(account: SocialAccount, days: number) {
    const axios = require('axios');
    const since = Math.floor(Date.now() / 1000) - days * 24 * 60 * 60;

    try {
      // Tokens from the Instagram Login flow are Instagram-scoped: they are not
      // valid against graph.facebook.com, and the account has no
      // instagram_business_account edge to look up. account.accountId is already
      // the Instagram user id.
      const postsResponse = await axios.get(
        `${instagramGraphUrlFor(account)}/${account.accountId}/media`,
        {
        params: {
          access_token: account.accessToken,
          fields:
            'id,caption,media_type,media_url,permalink,timestamp,thumbnail_url,like_count,comments_count,children{media_url,media_type,thumbnail_url}',
          since,
          limit: 100,
        },
      });

      const posts = [];

      for (const post of postsResponse.data.data || []) {
        // Insights are fetched per media rather than inlined in the fields above:
        // a metric that does not apply to one item (views on a still, say) fails
        // the whole request when inlined, losing every post.
        let insights: any[] = [];
        try {
          const insightsResponse = await axios.get(
            `${instagramGraphUrlFor(account)}/${post.id}/insights`,
            {
            params: { access_token: account.accessToken, metric: INSTAGRAM_MEDIA_METRICS },
          });
          insights = insightsResponse.data.data || [];
        } catch (insightError) {
          this.logger.warn(
            `[Instagram] Could not fetch insights for media ${post.id}:`,
            insightError.response?.data?.error?.message || getErrorMessage(insightError),
          );
        }

        const metric = (name: string) =>
          insights.find((i: any) => i.name === name)?.values?.[0]?.value || 0;

        const likes = metric('likes') || post.like_count || 0;
        const comments = metric('comments') || post.comments_count || 0;
        const analytics = {
          // Meta removed `impressions` and `engagement`; `views` and
          // `total_interactions` are their replacements.
          impressions: metric('views'),
          reach: metric('reach'),
          engagement: metric('total_interactions') || likes + comments,
          likes,
          comments,
          shares: metric('shares'),
          saves: metric('saved'),
          clicks: 0,
          videoViews: metric('views'),
        };

        const children = post.children?.data || [];
        const mediaUrls: string[] = children.length
          ? children.map((child: any) => child.media_url).filter(Boolean)
          : [post.media_url || post.thumbnail_url].filter(Boolean);

        // On a VIDEO item media_url is the playable file and thumbnail_url the poster.
        const mediaType = post.media_type?.toUpperCase();
        const contentType =
          mediaType === 'CAROUSEL_ALBUM'
            ? ContentType.CAROUSEL
            : mediaType === 'VIDEO'
              ? ContentType.VIDEO
              : ContentType.IMAGE;

        posts.push({
          platformPostId: post.id,
          content: post.caption || '',
          createdAt: new Date(post.timestamp),
          mediaUrls,
          thumbnailUrl:
            post.thumbnail_url && !mediaUrls.includes(post.thumbnail_url)
              ? post.thumbnail_url
              : undefined,
          linkUrl: post.permalink,
          contentType,
          analytics,
        });
      }

      return posts;
    } catch (error) {
      const reason = error.response?.data?.error?.message || getErrorMessage(error);
      this.logger.error('[Instagram] Failed to fetch posts:', error.response?.data || reason);
      throw new BadRequestException(`Failed to fetch Instagram posts: ${reason}`);
    }
  }

  /**
   * Fetch Twitter posts with analytics
   */
  private async fetchTwitterPosts(account: SocialAccount, days: number) {
    const axios = require('axios');
    const fresh = await this.ensureFreshToken(account);
    const startTime = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    try {
      let twitterUserId = fresh.accountId;
      if (!twitterUserId) {
        const meRes = await axios.get('https://api.x.com/2/users/me', {
          headers: { Authorization: `Bearer ${fresh.accessToken}` },
        });
        twitterUserId = meRes.data?.data?.id;
      }

      if (!twitterUserId) {
        throw new BadRequestException('Twitter/X account ID is missing — please reconnect your account.');
      }

      // X API v2 requires the numeric user ID (/2/users/:id/tweets), not /2/users/me/tweets
      const response = await axios.get(
        `https://api.x.com/2/users/${twitterUserId}/tweets`,
        {
          params: {
            'tweet.fields': 'created_at,public_metrics,attachments',
            'media.fields': 'url,preview_image_url',
            expansions: 'attachments.media_keys',
            start_time: startTime,
            max_results: 100,
          },
          headers: {
            Authorization: `Bearer ${fresh.accessToken}`,
          },
        }
      );

      const tweets = response.data.data || [];
      const media = response.data.includes?.media || [];

      const posts = tweets.map((tweet: any) => {
        const metrics = tweet.public_metrics || {};
        const tweetMedia = tweet.attachments?.media_keys?.map((key: string) =>
          media.find((m: any) => m.media_key === key)
        ).filter(Boolean) || [];

        const analytics = {
          impressions: metrics.impression_count || 0,
          reach: metrics.impression_count || 0, // Twitter doesn't separate reach/impressions
          engagement: (metrics.like_count || 0) + (metrics.reply_count || 0) + (metrics.retweet_count || 0),
          likes: metrics.like_count || 0,
          comments: metrics.reply_count || 0,
          shares: metrics.retweet_count || 0,
          saves: metrics.bookmark_count || 0,
          clicks: metrics.url_link_clicks || 0,
        };

        return {
          platformPostId: tweet.id,
          content: tweet.text || '',
          createdAt: new Date(tweet.created_at),
          mediaUrls: tweetMedia.map((m: any) => m.url || m.preview_image_url).filter(Boolean),
          linkUrl: `https://x.com/i/web/status/${tweet.id}`,
          contentType: tweetMedia.length > 0 ? 'image' : 'text',
          analytics,
        };
      });

      return posts;
    } catch (error: any) {
      if (error instanceof BadRequestException) throw error;
      const status = error?.response?.status;
      const detail =
        error?.response?.data?.detail ||
        error?.response?.data?.title ||
        error?.response?.data?.errors?.[0]?.message ||
        getErrorMessage(error);
      this.logger.error('[Twitter] Failed to fetch posts:', error?.response?.data || detail);
      if (status === 401) {
        throw new BadRequestException('Twitter/X session expired — please reconnect your X account.');
      }
      throw new BadRequestException(`Failed to fetch Twitter posts: ${detail}`);
    }
  }

  /**
   * Fetch LinkedIn posts (placeholder - requires LinkedIn Marketing API)
   */
  private async fetchLinkedInPosts(account: SocialAccount, days: number) {
    // LinkedIn requires Marketing API for analytics which has stricter requirements
    this.logger.warn('[LinkedIn] Post syncing not fully implemented yet');
    return [];
  }

  /**
   * Fetch YouTube videos (placeholder)
   */
  /**
   * Import platform posts to database
   */
  private async importPlatformPosts(account: SocialAccount, platformPosts: any[], userId?: string) {
    const importedPosts = [];

    for (const platformPost of platformPosts) {
      try {
        // Check if post already exists
        let postPlatform = await this.postPlatformRepository.findOne({
          where: {
            socialAccountId: account.id,
            platformPostId: platformPost.platformPostId,
          },
          relations: ['post'],
        });

        // Earlier Facebook /photos publishes stored the photo ID instead of `pageId_postId`;
        // match that suffix too so re-syncing updates the existing row instead of duplicating it.
        if (
          !postPlatform &&
          account.platform === 'facebook' &&
          typeof platformPost.platformPostId === 'string' &&
          platformPost.platformPostId.includes('_')
        ) {
          const objectId = platformPost.platformPostId.split('_').pop();
          if (objectId) {
            postPlatform = await this.postPlatformRepository.findOne({
              where: {
                socialAccountId: account.id,
                platformPostId: objectId,
              },
              relations: ['post'],
            });
            if (postPlatform) {
              postPlatform.platformPostId = platformPost.platformPostId;
            }
          }
        }

        if (postPlatform) {
          // Update existing post analytics and per-channel published URL
          postPlatform.analytics = platformPost.analytics;
          postPlatform.publishedAt = platformPost.createdAt;
          if (platformPost.linkUrl) {
            postPlatform.publishedUrl = platformPost.linkUrl;
          }
          await this.postPlatformRepository.save(postPlatform);

          // Refresh the media too, so posts imported before we captured playable
          // video sources are backfilled by a re-sync. Content is left alone.
          // Never overwrite an already-stored playable video URL (e.g. from a Soocify
          // upload) with a thumbnail-only image URL returned by YouTube/TikTok sync.
          if (postPlatform.post) {
            // Only refresh media on posts that came from a sync. A post written in
            // Soocify for several channels keeps its own media: one channel's copy
            // (an Instagram carousel's cover, say, on an expiring CDN URL) would
            // otherwise replace it, and channels still to publish would post that.
            const channelCount = await this.postPlatformRepository.count({
              where: { postId: postPlatform.postId },
            });
            const refreshMedia =
              (postPlatform.post.metadata as any)?.imported === true || channelCount <= 1;
            const existingHasPlayableVideo = (postPlatform.post.mediaUrls || []).some((u: string) =>
              this.isVideoMediaUrl(u),
            );
            const incomingHasPlayableVideo = (platformPost.mediaUrls || []).some((u: string) =>
              this.isVideoMediaUrl(u),
            );
            if (refreshMedia && (!existingHasPlayableVideo || incomingHasPlayableVideo)) {
              postPlatform.post.mediaUrls = platformPost.mediaUrls;
            }

            const keepSpecificVideoSubtype =
              [ContentType.REEL, ContentType.STORY].includes(postPlatform.post.contentType) &&
              platformPost.contentType === ContentType.VIDEO;
            if (refreshMedia && !keepSpecificVideoSubtype) {
              postPlatform.post.contentType = platformPost.contentType as ContentType;
            }

            // Do not write a single channel's permalink onto the shared post.linkUrl —
            // multi-platform posts store each channel's URL on postPlatform.publishedUrl.
            postPlatform.post.metadata = {
              ...(postPlatform.post.metadata || {}),
              ...(platformPost.thumbnailUrl ? { thumbnailUrl: platformPost.thumbnailUrl } : {}),
              ...(platformPost.embedUrl ? { embedUrl: platformPost.embedUrl } : {}),
            };
            await this.postRepository.save(postPlatform.post);
          }

          importedPosts.push({
            ...platformPost,
            postId: postPlatform.postId,
            imported: false, // Already existed
          });
        } else {
          // Create new post
          const post = this.postRepository.create({
            organizationId: account.organizationId,
            clientId: account.clientId,
            createdById: userId || undefined,
            // The platform's own title where it has one (YouTube), otherwise the
            // opening of the caption. "Imported Post" was showing for anything whose
            // caption was empty, which on video platforms is common.
            title:
              (platformPost as any).title?.substring(0, 200) ||
              platformPost.content?.substring(0, 100) ||
              'Imported Post',
            content: platformPost.content,
            mediaUrls: platformPost.mediaUrls,
            linkUrl: platformPost.linkUrl,
            status: PostStatus.PUBLISHED,
            contentType: platformPost.contentType as ContentType,
            createdAt: platformPost.createdAt,
            metadata: {
              imported: true,
              ...(platformPost.thumbnailUrl ? { thumbnailUrl: platformPost.thumbnailUrl } : {}),
              ...(platformPost.embedUrl ? { embedUrl: platformPost.embedUrl } : {}),
            },
          } as any);

          const savedPost = (await this.postRepository.save(post)) as any;

          // Create post-platform association
          postPlatform = this.postPlatformRepository.create({
            postId: savedPost.id,
            socialAccountId: account.id,
            platformPostId: platformPost.platformPostId,
            publishStatus: PublishStatus.PUBLISHED,
            publishedAt: platformPost.createdAt,
            publishedUrl: platformPost.linkUrl || null,
            analytics: platformPost.analytics,
          });

          await this.postPlatformRepository.save(postPlatform);

          importedPosts.push({
            ...platformPost,
            postId: savedPost.id,
            imported: true, // Newly created
          });
        }
      } catch (error) {
        this.logger.error(`[Import] Failed to import post ${platformPost.platformPostId}:`, getErrorMessage(error));
      }
    }

    return importedPosts;
  }
}
