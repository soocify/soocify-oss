import {
  Controller,
  Get,
  ParseUUIDPipe,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  UseGuards,
  Req,
  Res,
  HttpStatus,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { getErrorMessage } from '@/common/utils';
import { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { User } from '../users/entities/user.entity';
import { SocialAccountsService } from './social-accounts.service';
import { BlueskyOAuthService } from './adapters/bluesky-oauth.service';
import { ChannelInsightsService } from './channel-insights.service';
import { SocialAccountsScheduler } from './social-accounts.scheduler';
import { ConnectAccountDto } from './dto/connect-account.dto';
import { ConnectBlueskyDto } from './dto/connect-bluesky.dto';
import { ConnectWhatsAppDto } from './dto/connect-whatsapp.dto';
import { WhatsAppEmbeddedSignupDto } from './dto/whatsapp-embedded-signup.dto';
import { CreateWhatsAppTemplateDto } from './dto/whatsapp-template.dto';
import { UpdateAccountDto } from './dto/update-account.dto';
import { CreatePostDto } from './dto/create-post.dto';
import { CreatePinterestBoardDto } from './dto/create-pinterest-board.dto';
import { SyncPostsDto } from './dto/sync-posts.dto';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { CreditsService } from '../credits/credits.service';
import { TransactionReason } from '../credits/entities/credit-transaction.entity';
import { connect } from 'http2';

/** Text from a platform (page names, categories) going into server-rendered HTML. */
const escapeHtml = (value: unknown) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** A value inlined into a <script>: "</script>" or a quote in a name must not end it. */
const scriptJson = (value: unknown) =>
  JSON.stringify(value ?? null).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');

@ApiTags('social-accounts')
@Controller('social-accounts')
// Connected accounts carry tokens that can publish as the brand, so reading them — and
// especially connecting or removing one — is a permission rather than something every
// member has. The @Public OAuth callbacks below opt out of the guard chain entirely.
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions('social_accounts:read')
@ApiBearerAuth()
export class SocialAccountsController {
  constructor(
    private readonly socialAccountsService: SocialAccountsService,
    private readonly blueskyOAuthService: BlueskyOAuthService,
    private readonly channelInsights: ChannelInsightsService,
    private readonly socialAccountsScheduler: SocialAccountsScheduler,
    private readonly limits: SubscriptionLimitsService,
    private readonly credits: CreditsService,
    private readonly config: ConfigService,
  ) {}

  private frontendOrigin(): string {
    const raw = (this.config.get<string>('FRONTEND_URL') || process.env.FRONTEND_URL || 'http://localhost:3000').trim();
    try {
      return new URL(raw).origin;
    } catch {
      return 'http://localhost:3000';
    }
  }

  /**
   * The account picker posts the chosen page to a public route (the popup has no
   * login session). Which workspace it lands in must come from the OAuth callback,
   * not the request body, or anyone could attach accounts to any workspace.
   */
  private connectTicketKey(): Buffer {
    const secret = this.config.get<string>('auth.jwt.secret') || process.env.JWT_SECRET || '';
    return createHash('sha256').update(`social-connect:${secret}`).digest();
  }

  private signConnectTicket(platform: string, organizationId: string, clientId?: string | null): string {
    const payload = Buffer.from(
      JSON.stringify({ p: platform, o: organizationId, c: clientId || null, e: Date.now() + 30 * 60 * 1000 }),
    ).toString('base64url');
    const sig = createHmac('sha256', this.connectTicketKey()).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  private verifyConnectTicket(ticket: unknown, platform: string): { organizationId: string; clientId?: string } {
    const fail = () => new ForbiddenException('This connection link has expired. Start connecting again.');
    if (typeof ticket !== 'string' || !ticket.includes('.')) throw fail();
    const [payload, sig] = ticket.split('.');
    const expected = createHmac('sha256', this.connectTicketKey()).update(payload).digest();
    const given = Buffer.from(sig || '', 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw fail();
    let data: { p: string; o: string; c: string | null; e: number };
    try {
      data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      throw fail();
    }
    if (data.p !== platform || !data.o || typeof data.e !== 'number' || data.e < Date.now()) throw fail();
    return { organizationId: data.o, clientId: data.c || undefined };
  }

  /**
   * Use the plan's daily sync quota first; once spent, fall back to credits
   * scaled by the number of days requested (1 credit per 30 days, minimum 1).
   */
  private async resolveSyncCreditCost(organizationId: string, days: number): Promise<number> {
    const quota = await this.limits.syncQuota(organizationId);
    if (quota.unlimited || quota.remaining > 0) return 0;

    const cost = Math.max(1, Math.ceil(days / 30));
    const { balance } = await this.credits.getCreditBalance(organizationId);
    if (balance < cost) {
      throw new ForbiddenException(
        quota.max === 1
          ? `Your plan includes one channel refresh a day, and today's has already run. This ${days}-day sync requires ${cost} credit${cost === 1 ? '' : 's'} (balance: ${balance}). Upgrade or add credits to continue.`
          : `Your plan includes ${quota.max} channel refreshes a day, and today's have already been used. This ${days}-day sync requires ${cost} credit${cost === 1 ? '' : 's'} (balance: ${balance}). Upgrade or add credits to continue.`,
      );
    }
    return cost;
  }

  @Get()
  @ApiOperation({ summary: 'Get all connected social accounts' })
  @ApiResponse({ status: 200, description: 'List of connected accounts' })
  async getAccounts(@CurrentUser() user: User) {
    console.log(`[Controller - GetAccounts] User ID: ${user.id}, organizationId: ${user.organizationId}`);
    return this.socialAccountsService.getAccountsByOrganization(user.organizationId);
  }
  // DEBUG ENDPOINT REMOVED FOR SECURITY
  // The debug/all endpoint exposed all social accounts across organizations
  // If needed for development, use a local-only debug route with proper authorization
  @Post('post')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Post content to multiple social media accounts (legacy)' })
  @ApiResponse({ status: 200, description: 'Posting results' })
  async postToAccounts(
    @Body() postData: {
      accountIds: string[];
      content: string;
      mediaUrls?: string[];
      organizationId?: string;
      isShort?: boolean; // Flag for YouTube Shorts / Instagram Reels
    },
    @CurrentUser() user: User,
  ) {
    const orgId = user.organizationId;
    const results = await this.socialAccountsService.postToMultiplePlatforms(
      postData.accountIds,
      postData.content,
      postData.mediaUrls,
      orgId,
      postData.isShort,
    );
    return { results };
  }

  @Post('posts/create')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Create and post content with media metadata (enhanced)' })
  @ApiResponse({ status: 200, description: 'Post created and published successfully' })
  async createPost(
    @Body() createPostDto: CreatePostDto,
    @CurrentUser() user: User,
  ) {
    const orgId = user.organizationId;
    // Extract media URLs from media metadata or use legacy mediaUrls
    const mediaUrls = createPostDto.media?.map(m => m.url) || createPostDto.mediaUrls;
    console.log('[Create Post] Request received:', {
      accountIds: createPostDto.accountIds,
      contentLength: createPostDto.content?.length,
      mediaCount: mediaUrls?.length,
      isShort: createPostDto.isShort,
      organizationId: orgId,
    });
    // Log media details if available
    if (createPostDto.media && createPostDto.media.length > 0) {
      console.log('[Create Post] Media metadata:');
      createPostDto.media.forEach((media, index) => {
        console.log(`  [${index + 1}] ${media.type}: ${media.url}`);
        if (media.filename) console.log(`      Filename: ${media.filename}`);
        if (media.duration) console.log(`      Duration: ${media.duration}s`);
        if (media.width && media.height) console.log(`      Dimensions: ${media.width}x${media.height}`);
      });
    }

    const results = await this.socialAccountsService.postToMultiplePlatforms(
      createPostDto.accountIds,
      createPostDto.content,
      mediaUrls,
      orgId,
      createPostDto.isShort,
    );

    return {
      success: true,
      message: 'Post published successfully',
      results,
      media: createPostDto.media, // Return media metadata for frontend preview
    };
  }

  @Get('platforms')
  @ApiOperation({ summary: 'Get list of supported platforms' })
  @ApiResponse({ status: 200, description: 'List of supported platforms' })
  getSupportedPlatforms() {
    return this.socialAccountsService.getSupportedPlatforms();
  }

  @Get('platforms/scopes')
  @ApiOperation({ summary: 'Which OAuth permissions each platform is asked for' })
  @ApiResponse({ status: 200, description: 'Requested scopes, per platform' })
  getPlatformScopes() {
    // Declared before the ':id' routes below, or Nest matches this path as an account id.
    //
    // Read by the connect dialog so the consent list it shows is the list actually sent
    // to the provider. Several are environment-overridable, so a constant compiled into
    // the frontend cannot be right for every deployment — and was not right for this one.
    return this.socialAccountsService.getPlatformScopes();
  }

  @Get('platforms/compatibility')
  @ApiOperation({ summary: 'Get platform media compatibility information' })
  @ApiResponse({ status: 200, description: 'Platform compatibility matrix' })
  getPlatformCompatibility() {
    return {
      platforms: [
        {
          id: 'facebook',
          name: 'Facebook',
          supports: {
            text: true,
            images: true,
            videos: true,
            multipleImages: false,
            shorts: false,
          },
          imageFormats: ['jpg', 'jpeg', 'png', 'gif'],
          videoFormats: ['mp4', 'mov', 'avi'],
          maxImageSize: 10 * 1024 * 1024,
          maxVideoSize: 100 * 1024 * 1024,
          maxVideoDuration: 240 * 60,
        },
        {
          id: 'instagram',
          name: 'Instagram',
          supports: {
            text: false,
            images: true,
            videos: true,
            multipleImages: false,
            shorts: true,
          },
          imageFormats: ['jpg', 'jpeg', 'png'],
          videoFormats: ['mp4', 'mov'],
          maxImageSize: 8 * 1024 * 1024,
          maxVideoDuration: 60,
          aspectRatio: {
            min: 4 / 5,
            max: 1.91,
          },
        },
        {
          id: 'youtube',
          name: 'YouTube',
          supports: {
            text: false,
            images: false,
            videos: true,
            multipleImages: false,
            shorts: true,
          },
          imageFormats: [],
          videoFormats: ['mp4', 'mov', 'avi', 'wmv', 'flv', 'webm'],
          maxVideoSize: 256 * 1024 * 1024 * 1024,
          maxVideoDuration: 12 * 60 * 60,
          shortsMaxDuration: 60,
          shortsAspectRatio: 9 / 16,
          notes: 'Community posts (text/images) require YouTube Partner Program access.',
        },
        {
          id: 'twitter',
          name: 'Twitter/X',
          supports: {
            text: true,
            images: true,
            videos: true,
            multipleImages: true,
            shorts: false,
          },
          imageFormats: ['jpg', 'jpeg', 'png', 'gif', 'webp'],
          videoFormats: ['mp4', 'mov'],
          maxImageSize: 5 * 1024 * 1024,
          maxVideoSize: 512 * 1024 * 1024,
          maxVideoDuration: 140,
          maxImages: 4,
        },
        {
          id: 'linkedin',
          name: 'LinkedIn',
          supports: {
            text: true,
            images: true,
            videos: true,
            multipleImages: false,
            shorts: false,
          },
          imageFormats: ['jpg', 'jpeg', 'png'],
          videoFormats: ['mp4', 'mov'],
          maxImageSize: 10 * 1024 * 1024,
          maxVideoSize: 5 * 1024 * 1024 * 1024,
          maxVideoDuration: 10 * 60,
        },
      ],
    };
  }

  @Get('client/:clientId')
  @ApiOperation({ summary: 'Get social accounts for a specific client' })
  @ApiResponse({ status: 200, description: 'List of client social accounts' })
  async getClientAccounts(
    @Param('clientId') clientId: string,
    @CurrentUser() user: User,
  ) {
    return this.socialAccountsService.getAccountByClientId(clientId, user.organizationId);
  }

  @Post()
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: 'Create a social account with credentials' })
  @ApiResponse({ status: 201, description: 'Account created successfully' })
  async createAccount(
    @Body() accountData: {
      platform: string;
      accountName: string;
      accountId: string;
      accessToken?: string;
      organizationId?: string;
    },
    @CurrentUser() user: User,
  ) {
    const orgId = user.organizationId;
    return this.socialAccountsService.createAccount(
      accountData.platform,
      accountData,
      orgId,
    );
  }

  @Public()
  @Get('bluesky/client-metadata.json')
  @ApiOperation({ summary: 'Public AT Protocol OAuth client metadata for Bluesky' })
  @ApiResponse({ status: 200, description: 'OAuth client metadata JSON' })
  getBlueskyClientMetadata(@Res() res: Response) {
    // Raw JSON via @Res() bypasses TransformResponseInterceptor because AT Protocol
    // authorization servers validate top-level client_id/redirect_uris fields directly.
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.json(this.blueskyOAuthService.getClientMetadata());
  }

  @Public()
  @Get('bluesky/jwks.json')
  @ApiOperation({ summary: 'Public JWKS for Bluesky OAuth confidential client authentication' })
  @ApiResponse({ status: 200, description: 'JWKS JSON' })
  getBlueskyJwks(@Res() res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.json(this.blueskyOAuthService.getJwks());
  }

  @Get(':platform/oauth-url')
  @ApiOperation({ summary: 'Get OAuth URL for a platform (authenticated)' })
  @ApiResponse({ status: 200, description: 'OAuth URL returned' })
  async getOAuthUrl(
    @Param('platform') platform: string,
    @Query('organizationId') organizationId: string,
    @Query('clientId') clientId: string,
    @Query('mode') mode: string,
    @Query('handle') handle: string,
    @CurrentUser() user: User,
  ) {
    // Use provided organizationId or default to user's organization. The OAuth state
    // decides where the account lands, so the caller must belong to that workspace and
    // the client must be one of its clients.
    const targetOrgId = organizationId || user.organizationId;
    await this.socialAccountsService.assertCanConnectTo(user, targetOrgId, clientId);
    const authUrl = await this.socialAccountsService.getOAuthUrl(
      platform,
      targetOrgId,
      user.id,
      clientId, // Pass clientId to the service
      mode,
      handle,
    );
    console.log(`[Get OAuth URL] Platform: ${platform}`);
    console.log(`[Get OAuth URL] Generated URL: ${authUrl}`);
    // Debug: try to decode state to verify codeVerifier presence
    try {
      const decoded = JSON.parse(Buffer.from(authUrl.split('?state=')[1], 'base64').toString());
      const hasCodeVerifier = !!decoded?.codeVerifier;
      console.log(`[Get OAuth URL] Decoded state keys:`, Object.keys(decoded || {}));
      console.log(`[Get OAuth URL] codeVerifier present: ${hasCodeVerifier}`);
    } catch (e) {
      console.warn('[Get OAuth URL] Failed to decode state for debug');
    // Parse the URL to show it in a more readable format
    }
    const urlObj = new URL(authUrl);
    console.log(`[Get OAuth URL] Base URL: ${urlObj.origin}${urlObj.pathname}`);
    console.log(`[Get OAuth URL] Parameters:`);
    urlObj.searchParams.forEach((value, key) => {
      console.log(`  ${key}: ${value}`);
    });
    console.log(`[Get OAuth URL] URL Length: ${authUrl.length}`);
    console.log(`[Get OAuth URL] Initiating redirect...`);
    return {
      url: authUrl,
      parsed: {
        baseUrl: `${urlObj.origin}${urlObj.pathname}`,
        params: Object.fromEntries(urlObj.searchParams.entries())
      }
    };
  }
  @Get(':platform/connect')
  @ApiOperation({ summary: 'Initiate OAuth connection for a platform' })
  @ApiResponse({ status: 302, description: 'Redirect to OAuth provider' })
  async connectPlatform(
    @Param('platform') platform: string,
    @Query('organizationId') organizationId: string,
    @Query('clientId') clientId: string,
    @Query('mode') mode: string,
    @Query('handle') handle: string,
    @CurrentUser() user: User,
    @Res() res: Response,
  ) {
    const authUrl = await this.getOAuthUrl(platform, organizationId, clientId, mode, handle, user);
    console.log(`[Controller - Connect] Platform: ${platform}`);
    console.log(`[Controller - Connect] Generated Auth URL: ${authUrl.url}`);
    console.log(`[Controller - Connect] URL Length: ${authUrl.url.length}`);
    console.log(`[Controller - Connect] Initiating redirect...`);
    return res.redirect(authUrl.url);
  }
  @Public()
  @Get(':platform/callback')
  @ApiOperation({ summary: 'Handle OAuth callback from platform' })
  @ApiResponse({ status: 200, description: 'Account connected successfully' })
  async handleCallback(
    @Param('platform') platform: string,
    @Query('code') code: string,
    @Query('state') state: string,
    @Query('iss') iss: string,
    @Query('error') error: string,
    @Query('error_description') errorDescription: string,
    @Query('hub.mode') hubMode: string,                    // 
  @Query('hub.verify_token') hubVerifyToken: string,     // 
  @Query('hub.challenge') hubChallenge: string,             // 
    @Req() req: Request,
    @Res() res: any,
  ) {
    if (hubMode === 'subscribe' && hubVerifyToken) {
      const expectedToken = process.env.META_WEBHOOK_VERIFY_TOKEN || '';
      const providedBuf = Buffer.from(String(hubVerifyToken));
      const expectedBuf = Buffer.from(expectedToken);
      const tokenMatches =
        expectedBuf.length > 0 &&
        providedBuf.length === expectedBuf.length &&
        timingSafeEqual(providedBuf, expectedBuf);

      if (tokenMatches) {
        console.log('[Webhook] Meta verification successful');
        return res.status(200).type('text/plain').send(String(hubChallenge || ''));
      } else {
        console.warn('[Webhook] Invalid verify token');
        return res.status(403).type('text/plain').send('Forbidden');
      }
    }
    // Helper function to render error page
    const renderErrorPage = (errorTitle: string, errorMessage: string, platformName: string) => {
      const platformLogos: Record<string, string> = {
        facebook: '📘',
        instagram: '📷',
        twitter: '🐦',
        linkedin: '💼',
        tiktok: '🎵',
        youtube: '▶️',
        threads: '🧵',
        pinterest: '📌',
        bluesky: '🦋',
        mastodon: '🐘',
        google_business: '🏪'
      };
      const logo = platformLogos[platformName.toLowerCase()] || '🔗';

      return `
        <!DOCTYPE html>
        <html>
          <head>
            <title>Connection Failed</title>
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <style>
              * { box-sizing: border-box; margin: 0; padding: 0; }
              body {
                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
                background: #0f1012;
                color: #f4f4f5;
                min-height: 100vh;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 20px;
              }
              .container {
                background: white;
                border-radius: 16px;
                padding: 40px;
                max-width: 500px;
                width: 100%;
                box-shadow: 0 20px 60px rgba(0,0,0,0.3);
                text-align: center;
              }
              .logo {
                font-size: 64px;
                margin-bottom: 20px;
                animation: shake 0.5s ease-in-out;
              }
              @keyframes shake {
                0%, 100% { transform: translateX(0); }
                25% { transform: translateX(-10px); }
                75% { transform: translateX(10px); }
              }
              .error-icon {
                font-size: 48px;
                margin-bottom: 16px;
              }
              h2 {
                color: #d32f2f;
                margin-bottom: 16px;
                font-size: 24px;
              }
              .error-message {
                color: #555;
                line-height: 1.6;
                margin-bottom: 24px;
                font-size: 15px;
                padding: 16px;
                background: #fff3e0;
                border-radius: 8px;
                border-left: 4px solid #ff9800;
                text-align: left;
              }
              .close-button {
                background: #c2470f;
                color: white;
                border: none;
                padding: 14px 32px;
                border-radius: 8px;
                font-size: 16px;
                font-weight: 600;
                cursor: pointer;
                transition: transform 0.2s, background 0.2s;
              }
              .close-button:hover {
                background: #a63c0c;
                transform: translateY(-1px);
              }
              .close-button:active {
                transform: translateY(0);
              }
              .auto-close {
                color: #999;
                font-size: 13px;
                margin-top: 16px;
              }
            </style>
          </head>
          <body>
            <div class="container">
              <div class="logo">${logo}</div>
              <div class="error-icon">❌</div>
              <h2>${escapeHtml(errorTitle)}</h2>
              <div class="error-message">${escapeHtml(errorMessage)}</div>
              <button class="close-button" onclick="closeWindow()">Close Window</button>
              <div class="auto-close">This window will close automatically in <span id="countdown">10</span> seconds</div>
            </div>
            <script>
              let countdown = 10;
              const countdownEl = document.getElementById('countdown');

              const timer = setInterval(() => {
                countdown--;
                if (countdownEl) countdownEl.textContent = countdown;
                if (countdown <= 0) {
                  clearInterval(timer);
                  closeWindow();
                }
              }, 1000);

              function closeWindow() {
                // Send error message to parent window
                if (window.opener) {
                  window.opener.postMessage({
                    type: 'oauth-error',
                    error: ${scriptJson(errorTitle)},
                    errorDescription: ${scriptJson(errorMessage)},
                    platform: ${scriptJson(platformName)}
                  }, '*');
                }

                // Try to close the window
                window.close();

                // If window didn't close (some browsers prevent this), show message
                setTimeout(() => {
                  document.body.innerHTML = '<div class="container"><h2>Please close this window</h2><p>You can now safely close this window and return to the app.</p></div>';
                }, 100);
              }
            </script>
          </body>
        </html>
      `;
    };

    if (error) {
      console.error(`[Callback] OAuth error: ${error}`);
      return res.send(renderErrorPage(
        'Authentication Failed',
        errorDescription || error || 'An error occurred during authentication',
        platform
      ));
    }

    try {
      const result = await this.socialAccountsService.handleOAuthCallback(
        platform,
        code,
        state,
        iss,
      );
      // Check if page selection is needed (Facebook, Instagram, or LinkedIn)
      if (result.needsPageSelection) {
        const itemType = result.platform === 'instagram' || result.platform === 'linkedin' ? 'accounts' : 'pages';
        const items = result.platform === 'instagram' || result.platform === 'linkedin' ? result.accounts : result.pages;
        // Auto-save if only one item (but not for LinkedIn - always show selection for LinkedIn)
        if (items && items.length === 1 && result.platform !== 'linkedin') {
          const item = items[0];
          let savedAccount;
          if (result.platform === 'instagram') {
            savedAccount = await this.socialAccountsService.connectInstagramAccount(
              {
                accountId: item.id,
                username: item.username,
                name: item.name,
                accessToken: item.accessToken,
                profileImage: item.profileImage,
                followerCount: item.followerCount,
              },
              result.organizationId,
              result.clientId
            );
          } else if (result.platform === 'linkedin') {
            savedAccount = await this.socialAccountsService.connectLinkedInAccount(
              {
                accountId: item.id,
                name: item.name,
                accountType: item.accountType,
                username: item.username,
                accessToken: item.accessToken,
                profileImage: item.profileImage,
                followerCount: item.followerCount,
              },
              result.organizationId,  // Add organizationId as the second argument
              result.clientId 
            );
          } else {
            // Validate we have a Page Access Token, never fall back to User token
            console.log('[Callback] Facebook page data:', {
              id: item.id,
              name: item.name,
              has_access_token: !!item.access_token,
              keys: Object.keys(item)
            });

            if (!item.access_token) {
              console.error('[Callback] Missing page access token. Full item:', JSON.stringify(item, null, 2));
              throw new BadRequestException(
                'Missing Page Access Token. Facebook requires Page-specific tokens for the new Pages experience. ' +
                'Please ensure your Facebook app has the following permissions: pages_show_list, pages_manage_posts, pages_read_engagement. ' +
                'If you are not an admin/developer of this Facebook app, the app owner needs to complete Facebook App Review for these permissions.'
              );
            }

            savedAccount = await this.socialAccountsService.connectFacebookPage(
              {
                pageId: item.id,
                pageName: item.name,
                pageAccessToken: item.access_token,
                userAccessToken: result.userAccessToken,
                profileImage: item.picture?.data?.url,
                followerCount: item.followerCount
              },
              result.organizationId,
              result.clientId
            )
          }
          console.log(`[Callback] Auto-saved single ${itemType.slice(0, -1)} successfully`);
          const platformDisplayName = result.platform === 'instagram' ? 'Instagram' : result.platform === 'linkedin' ? 'LinkedIn' : 'Facebook';
          return res.send(`
            <!DOCTYPE html>
            <html>
              <head><title>Success</title></head>
              <body>
                <h2>${platformDisplayName} Account Connected Successfully! Closing window...</h2>
                <script>
                  console.log('Sending success message for auto-saved ${itemType.slice(0, -1)}');
                  if (window.opener) {
                    window.opener.postMessage({
                      type: 'oauth-success',
                      platform: ${scriptJson(platform)},
                      // Never the saved row itself: it carries the page's access token.
                      account: ${scriptJson({ id: (savedAccount as any)?.id, platform: (savedAccount as any)?.platform, accountName: (savedAccount as any)?.accountName, profileImageUrl: (savedAccount as any)?.profileImageUrl })}
                    }, '*');
                    setTimeout(() => window.close(), 500);
                  } else {
                    document.body.innerHTML = '<h2>Success!</h2><p>Please close this window and return to the app.</p>';
                  }
                </script>
              </body>
            </html>
          `);
        }
        // Multiple items - show selection form
        const platformName = result.platform === 'instagram' ? 'Instagram' : result.platform === 'linkedin' ? 'LinkedIn' : 'Facebook';
        const bgColor = result.platform === 'instagram' ? '#E4405F' : result.platform === 'linkedin' ? '#0A66C2' : '#1877F2';
        return res.send(`
          <!DOCTYPE html>
          <html>
            <head>
              <title>Select ${platformName} ${result.platform === 'instagram' || result.platform === 'linkedin' ? 'Account' : 'Page'}</title>
              <style>
                * { box-sizing: border-box; }
                body {
                  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
                  margin: 0;
                  padding: 20px;
                  background: #0f1012;
                  color: #f4f4f5;
                  min-height: 100vh;
                  display: flex;
                  align-items: center;
                  justify-content: center;
                }
                .container {
                  background: #18191d;
                  border: 1px solid #2b2d34;
                  border-radius: 14px;
                  padding: 28px;
                  max-width: 500px;
                  width: 100%;
                  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
                }
                h2 {
                  margin: 0 0 8px;
                  color: #f4f4f5;
                  font-size: 22px;
                }
                .subtitle {
                  color: #a1a1aa;
                  margin: 0 0 22px;
                  font-size: 14px;
                }
                .page-list {
                  list-style: none;
                  padding: 0;
                  margin: 0 0 20px;
                }
                .page-item {
                  display: flex;
                  align-items: center;
                  gap: 12px;
                  border: 1.5px solid #2b2d34;
                  border-radius: 10px;
                  padding: 14px;
                  margin-bottom: 12px;
                  cursor: pointer;
                  background: #131417;
                  transition: all 0.2s;
                }
                .page-item:hover {
                  border-color: #ff8a52;
                  background: rgba(255, 138, 82, 0.06);
                }
                .page-item.selected {
                  border-color: #ff8a52;
                  background: rgba(255, 138, 82, 0.12);
                }
                .page-avatar {
                  width: 48px;
                  height: 48px;
                  border-radius: 50%;
                  background: ${bgColor};
                  color: white;
                  display: flex;
                  align-items: center;
                  justify-content: center;
                  font-weight: 700;
                  font-size: 18px;
                  overflow: hidden;
                  flex-shrink: 0;
                }
                .page-info {
                  flex: 1;
                  min-width: 0;
                }
                .page-name {
                  font-weight: 600;
                  color: #f4f4f5;
                  margin: 0 0 4px;
                  font-size: 15px;
                }
                .page-meta {
                  color: #a1a1aa;
                  margin: 0;
                  font-size: 13px;
                }
                .radio-check {
                  width: 20px;
                  height: 20px;
                  border-radius: 50%;
                  border: 2px solid #52525b;
                  flex-shrink: 0;
                }
                .page-item.selected .radio-check {
                  background: #ff8a52;
                  border-color: #ff8a52;
                  position: relative;
                }
                .page-item.selected .radio-check::after {
                  content: '✓';
                  color: #111;
                  font-weight: 700;
                  position: absolute;
                  top: 50%;
                  left: 50%;
                  transform: translate(-50%, -50%);
                  font-size: 12px;
                }
                .button {
                  width: 100%;
                  padding: 12px 24px;
                  border: none;
                  border-radius: 8px;
                  font-size: 14px;
                  font-weight: 600;
                  cursor: pointer;
                  transition: background 0.2s;
                }
                .button-primary {
                  background: #c2470f;
                  color: white;
                }
                .button-primary:hover:not(:disabled) {
                  background: #a63c0c;
                }
                .button-primary:disabled {
                  background: #2b2d34;
                  color: #71717a;
                  cursor: not-allowed;
                }
                .error {
                  color: #f87171;
                  margin: 12px 0;
                  font-size: 13px;
                  display: none;
                }
                .loading {
                  text-align: center;
                }
              </style>
            </head>
            <body>
              <div class="container">
                <h2>Select ${platformName} ${result.platform === 'instagram' || result.platform === 'linkedin' ? 'Account' : 'Page'}</h2>
                <p class="subtitle">Choose which ${result.platform === 'instagram' || result.platform === 'linkedin' ? 'account' : 'page'} you want to connect to Soocify</p>
                <ul class="page-list" id="pageList">
                  ${items.map((item: any, index: number) => {
                    const itemId = item.id || item.accountId;
                    const itemName = result.platform === 'instagram' ? (item.name || item.username) : item.name;
                    let itemMeta = '';
                    if (result.platform === 'instagram') {
                      itemMeta = '@' + item.username;
                    } else if (result.platform === 'linkedin') {
                      itemMeta = item.accountType === 'personal' ? 'Personal Profile' : 'Company Page';
                    } else {
                      itemMeta = item.category || 'Facebook Page';
                    }
                    const followerText = item.followerCount ? ` • ${item.followerCount.toLocaleString()} followers` : '';
                    const avatarLetter = result.platform === 'instagram' ? 'i' : result.platform === 'linkedin' ? 'L' : 'f';
                    return `
                    <li class="page-item" data-item-id="${escapeHtml(itemId)}" data-item-index="${index}">
                      <div class="page-avatar">
                        ${item.profileImage ? `<img src="${escapeHtml(item.profileImage)}" style="width:100%;height:100%;border-radius:50%;object-fit:cover;" />` : avatarLetter}
                      </div>
                      <div class="page-info">
                        <p class="page-name">${escapeHtml(itemName)}</p>
                        <p class="page-meta">${escapeHtml(itemMeta)}${escapeHtml(followerText)}</p>
                      </div>
                      <div class="radio-check"></div>
                    </li>
                  `;
                  }).join('')}
                </ul>
                <div id="error" class="error"></div>
                <button id="connectBtn" class="button button-primary" disabled>Connect ${result.platform === 'instagram' || result.platform === 'linkedin' ? 'Account' : 'Page'}</button>
              </div>
              <script>
                const items = ${scriptJson(items)};
                const organizationId = ${scriptJson(result.organizationId)};
                const clientId = ${scriptJson(result.clientId || '')};
                const platform = ${scriptJson(result.platform)};
                const userAccessToken = ${scriptJson(result.userAccessToken || '')};
                const connectTicket = ${scriptJson(this.signConnectTicket(result.platform, result.organizationId, result.clientId))};
                let selectedIndex = null;
                // Handle item selection
                document.querySelectorAll('.page-item').forEach((item, index) => {
                  item.addEventListener('click', () => {
                    // Remove previous selection
                    document.querySelectorAll('.page-item').forEach(i => i.classList.remove('selected'));
                    // Add new selection
                    item.classList.add('selected');
                    selectedIndex = index;
                    // Enable button
                    document.getElementById('connectBtn').disabled = false;
                  });
                });
                // Handle connect button
                document.getElementById('connectBtn').addEventListener('click', async () => {
                  if (selectedIndex === null) return;
                  const selectedItem = items[selectedIndex];
                  const button = document.getElementById('connectBtn');
                  const errorEl = document.getElementById('error');
                  button.disabled = true;
                  button.textContent = 'Connecting...';
                  errorEl.style.display = 'none';
                  try {
                    console.log('Connecting ${itemType.slice(0, -1)}:', selectedItem.name || selectedItem.username);
                    // Prepare request body based on platform
                    let requestBody;
                    let endpoint;
                    if (platform === 'instagram') {
                      requestBody = {
                        accountId: selectedItem.id,
                        username: selectedItem.username,
                        name: selectedItem.name || selectedItem.username,
                        accessToken: selectedItem.accessToken,
                        profileImage: selectedItem.profileImage,
                        followerCount: selectedItem.followerCount,
                        organizationId: organizationId,
                      };
                      endpoint = '/api/v1/social-accounts/instagram/save-selected-account';
                    } else if (platform === 'linkedin') {
                      requestBody = {
                        accountId: selectedItem.accountId,
                        accountType: selectedItem.accountType,
                        name: selectedItem.name,
                        username: selectedItem.username,
                        accessToken: selectedItem.accessToken || userAccessToken,
                        profileImage: selectedItem.profileImage,
                        followerCount: selectedItem.followerCount,
                        linkedinApp: selectedItem.linkedinApp || ${scriptJson(result.linkedinMode || 'personal')},
                        organizationId: organizationId,
                        clientId: clientId,
                        connectTicket: connectTicket,
                      };
                      endpoint = '/api/v1/social-accounts/linkedin/save-selected-account';
                    } else if (platform === 'facebook') {
                      requestBody = {
                        pageId: selectedItem.id,
                        pageName: selectedItem.name,
                        pageAccessToken: selectedItem.access_token,
                        userAccessToken: userAccessToken,
                        profileImage: selectedItem.picture?.data?.url,
                        followerCount: selectedItem.followerCount,
                        organizationId: organizationId,
                        clientId: clientId,
                        connectTicket: connectTicket,
                      };
                      endpoint = '/api/v1/social-accounts/facebook/save-selected-page';
                    }
                    
                    console.log('Sending request to:', endpoint);
                    console.log('Request body:', requestBody);

                    const response = await fetch(endpoint, {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                      },
                      body: JSON.stringify(requestBody),
                    });

                    console.log('Response status:', response.status);

                    if (!response.ok) {
                      const errorText = await response.text();
                      console.error('Response error:', errorText);
                      throw new Error(\`HTTP error! status: \${response.status}, message: \${errorText}\`);
                    }

                    const result = await response.json();
                    console.log('Connection successful:', result);

                    button.textContent = 'Connected!';
                    button.style.background = '#4caf50';
                    // Notify parent window without leaking OAuth tokens and with an exact origin
                    if (window.opener) {
                      const safeAccount = selectedItem ? {
                        id: selectedItem.id,
                        name: selectedItem.name,
                        username: selectedItem.username,
                        profileImage: selectedItem.profileImage,
                      } : null;
                      window.opener.postMessage({
                        type: 'social-account-connected',
                        platform: platform,
                        account: safeAccount,
                        success: true,
                      }, ${scriptJson(this.frontendOrigin())});
                      setTimeout(() => window.close(), 1000);
                    }
                  } catch (error) {
                    const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
                    console.error('Error connecting ' + (platform === 'instagram' || platform === 'linkedin' ? 'account' : 'page') + ':', errorMessage);
                    if (errorEl) {
                      errorEl.textContent = 'Failed to connect ' + (platform === 'instagram' || platform === 'linkedin' ? 'account' : 'page') + ': ' + errorMessage;
                      errorEl.style.display = 'block';
                    }
                    if (button) {
                      button.disabled = false;
                      button.textContent = 'Connect ' + (platform === 'instagram' || platform === 'linkedin' ? 'Account' : 'Page');
                    }
                  }
                });
              </script>
            </body>
          </html>
        `);
      } else {
        // Normal flow for other platforms
        console.log(`[Callback] Success, closing popup`);

        // The popup broadcasts to window.opener, so only non-secret fields go in the
        // payload — never the access or refresh token the account was just created with.
        const connectedSummary = {
          id: result?.id,
          platform: result?.platform,
          accountName: result?.accountName,
          accountId: result?.accountId,
          profileImageUrl: result?.profileImageUrl,
        };

        res.send(`
          <!DOCTYPE html>
          <html>
            <head>
              <title>Success</title>
              <style>
                body { font-family: Arial, sans-serif; text-align: center; padding: 20px; }
                h2 { color: #4CAF50; }
              </style>
            </head>
            <body>
              <h2>Authentication successful! Closing window...</h2>
              <script>
                console.log('Sending success message');
                if (window.opener) {
                  window.opener.postMessage({
                    type: 'oauth-success',
                    platform: ${scriptJson(platform)},
                    account: ${scriptJson(connectedSummary)}
                  }, ${scriptJson(this.frontendOrigin())});
                  setTimeout(() => window.close(), 500);
                } else {
                  document.body.innerHTML = '<h2>Success!</h2><p>Please close this window and return to the app.</p>';
                }
              </script>
            </body>
          </html>
        `);
      }
    } catch (error) {
      console.error(`[Callback] Error during OAuth callback:`, error);

      // Extract error message
      const errorMessage = error?.response?.message || error?.message || 'An unexpected error occurred during authentication';

      return res.send(renderErrorPage(
        'Connection Failed',
        errorMessage,
        platform
      ));
    }
  }


  @Post('facebook/connect-page')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: 'Connect a selected Facebook page' })
  @ApiResponse({ status: 201, description: 'Facebook page connected successfully' })
  async connectFacebookPage(
    @Body() connectData: {
      pageId: string;
      pageName: string;
      pageAccessToken: string;
      organizationId?: string;
    },
    @CurrentUser() user: User,
  ) {
    try {
      return await this.socialAccountsService.connectFacebookPage({
        pageId: connectData.pageId,
        pageName: connectData.pageName,
        pageAccessToken: connectData.pageAccessToken,
      }, user.organizationId);
    } catch (error) {
      throw new BadRequestException(error?.message || 'Failed to connect Facebook page');
    }
  }

  /**
   * The other way to connect Instagram: through the Facebook Page that owns it.
   *
   * Instagram Login stays the default — it is fewer steps and needs no Page — but an
   * account linked this way carries the Page's token, which is what Meta serves
   * Instagram direct messages and insights on.
   */
  @Get('instagram/via-facebook')
  @ApiOperation({ summary: 'Instagram accounts reachable through a connected Facebook page' })
  async listInstagramViaFacebook(@CurrentUser() user: User) {
    return this.socialAccountsService.listInstagramAccountsViaFacebook(user.organizationId);
  }

  @Post('instagram/via-facebook')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: 'Connect an Instagram account through its Facebook page' })
  async connectInstagramViaFacebook(
    @CurrentUser() user: User,
    @Body() body: { pageId: string; clientId?: string },
  ) {
    return this.socialAccountsService.connectInstagramViaFacebook(
      user.organizationId,
      body.pageId,
      body.clientId,
    );
  }

  @Post('instagram/connect-account')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: 'Connect a selected Instagram account' })
  @ApiResponse({ status: 201, description: 'Instagram account connected successfully' })
  async connectInstagramAccount(
    @Body() connectData: {
      accountId: string;
      username: string;
      name: string;
      accessToken: string;
      organizationId?: string;
    },
    @CurrentUser() user: User,
  ) {
    return this.socialAccountsService.connectInstagramAccount(
      {
        accountId: connectData.accountId,
        username: connectData.username,
        name: connectData.name,
        accessToken: connectData.accessToken,
      },
      user.organizationId,
    );
  }

  @Post('linkedin/connect-account')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: 'Connect a selected LinkedIn account' })
  @ApiResponse({ status: 201, description: 'LinkedIn account connected successfully' })
  async connectLinkedInAccount(
    @Body() connectData: {
      accountId: string;
      accountType: string;
      accessToken: string;
      accountName: string; // Added required field
      username: string;    // Added required field
      profileImage?: string;
      followerCount?: number;
      organizationId?: string;
      clientId?: string;
    },
    @CurrentUser() user: User,
  ) {
    return this.socialAccountsService.connectLinkedInAccount(
      {
        accountId: connectData.accountId,
        accountType: connectData.accountType,
        name: connectData.accountName,
        username: connectData.username,
        accessToken: connectData.accessToken,
        profileImage: connectData.profileImage,
        followerCount: connectData.followerCount,
      },
      user.organizationId,
      connectData.clientId
    );
  }

  @Public()
  @Post('facebook/save-selected-page')
  @ApiOperation({ summary: 'Save selected Facebook page (OAuth callback)' })
  @ApiResponse({ status: 201, description: 'Facebook page saved successfully' })
  async saveSelectedFacebookPage(
    @Body() data: {
      pageId: string;
      pageName: string;
      pageAccessToken: string;
      userAccessToken?: string;
      profileImage?: string;
      followerCount?: number;
      organizationId: string;
      clientId?: string;
      connectTicket?: string;
    },
  ) {
    const target = this.verifyConnectTicket(data?.connectTicket, 'facebook');
    data.organizationId = target.organizationId;
    data.clientId = target.clientId;
    return this.socialAccountsService.connectFacebookPage(
      {
        pageId: data.pageId,
        pageName: data.pageName,
        pageAccessToken: data.pageAccessToken,
        userAccessToken: data.userAccessToken,
        profileImage: data.profileImage,
        followerCount: data.followerCount,
      },
      data.organizationId,
      data.clientId,
    );
  }

  @Public()
  @Post('linkedin/save-selected-account')
  @ApiOperation({ summary: 'Save selected LinkedIn account (OAuth callback)' })
  @ApiResponse({ status: 201, description: 'LinkedIn account saved successfully' })
  async saveSelectedLinkedInAccount(
    @Body() data: {
      accountId: string;
      accountType: string;
      name: string;
      accessToken: string;
      organizationId: string;
      clientId?: string;
      username?: string;
      profileImage?: string;
      followerCount?: number;
      linkedinApp?: string;
      connectTicket?: string;
    },
  ) {
    const target = this.verifyConnectTicket(data?.connectTicket, 'linkedin');
    data.organizationId = target.organizationId;
    data.clientId = target.clientId;
    console.log(`\n========== SAVE SELECTED LINKEDIN ACCOUNT (OAuth Callback) ==========`);
    console.log('Request data:', {
      accountId: data.accountId,
      accountType: data.accountType,
      name: data.name,
      username: data.username,
      organizationId: data.organizationId,
      clientId: data.clientId,
      hasAccessToken: !!data.accessToken,
    });

    const result = await this.socialAccountsService.connectLinkedInAccount(
      {
        accountId: data.accountId,
        accountType: data.accountType,
        name: data.name,
        username: data.username || data.name,
        accessToken: data.accessToken,
        profileImage: data.profileImage,
        followerCount: data.followerCount,
        linkedinApp: data.linkedinApp,
      },
      data.organizationId,
      data.clientId,
    );

    console.log(`[Save LinkedIn Account] Successfully saved account ID: ${result.id}`);
    console.log(`[Save LinkedIn Account] Account details:`, {
      id: result.id,
      platform: result.platform,
      accountName: result.accountName,
      accountId: result.accountId,
      organizationId: result.organizationId,
      isActive: result.isActive,
    });
    return result;
  }

  @Post('instagram/save-selected-account')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: 'Save selected Instagram account (internal use)' })
  @ApiResponse({ status: 201, description: 'Instagram account saved successfully' })
  async saveSelectedInstagramAccount(
    @Body() data: {
      accountId: string;
      username: string;
      name: string;
      accessToken: string;
      organizationId?: string;
    },
    @CurrentUser() user: User,
  ) {
    console.log(`\n========== SAVE SELECTED INSTAGRAM ACCOUNT (OAuth Callback) ==========`);
    const result = await this.socialAccountsService.connectInstagramAccount(
      {
        accountId: data.accountId,
        username: data.username,
        name: data.name,
        accessToken: data.accessToken,
      },
      user.organizationId,
    );
    console.log(`========== SAVE SELECTED INSTAGRAM ACCOUNT SUCCESS ==========\n`);
    return result;
  }

  @Post('bluesky/connect')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: 'Connect a Bluesky account with a handle and app password' })
  @ApiResponse({ status: 201, description: 'Account connected successfully' })
  async connectBluesky(
    @Body() connectDto: ConnectBlueskyDto,
    @CurrentUser() user: User,
  ) {
    return this.socialAccountsService.connectBluesky(
      connectDto,
      user.organizationId,
      connectDto.clientId,
    );
  }

  @Get(':id/whatsapp/templates')
  @ApiOperation({ summary: "List the WhatsApp account's message templates" })
  listWhatsAppTemplates(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.socialAccountsService.listWhatsAppTemplates(id, user.organizationId);
  }

  @Post(':id/whatsapp/templates')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: 'Create a WhatsApp message template and send it to Meta for review' })
  createWhatsAppTemplate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateWhatsAppTemplateDto,
    @CurrentUser() user: User,
  ) {
    return this.socialAccountsService.createWhatsAppTemplate(id, user.organizationId, dto);
  }

  @Delete(':id/whatsapp/templates/:name')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: 'Delete a WhatsApp message template' })
  deleteWhatsAppTemplate(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('name') name: string,
    @CurrentUser() user: User,
  ) {
    return this.socialAccountsService.deleteWhatsAppTemplate(id, user.organizationId, name);
  }

  @Get('whatsapp/embedded-config')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: "Settings for Meta's WhatsApp Embedded Signup popup (null when not set up)" })
  whatsAppEmbeddedConfig() {
    return { config: this.socialAccountsService.whatsAppEmbeddedConfig() };
  }

  @Post('whatsapp/embedded-signup')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: "Finish Meta's WhatsApp Embedded Signup and connect the number" })
  @ApiResponse({ status: 201, description: 'Account connected successfully' })
  async whatsAppEmbeddedSignup(@Body() dto: WhatsAppEmbeddedSignupDto, @CurrentUser() user: User) {
    await this.socialAccountsService.assertCanConnectTo(user, user.organizationId, dto.clientId);
    return this.socialAccountsService.connectWhatsAppEmbedded(dto, user.organizationId, dto.clientId);
  }

  @Post('whatsapp/connect')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: 'Connect a WhatsApp Business number with a phone number ID and token' })
  @ApiResponse({ status: 201, description: 'Account connected successfully' })
  async connectWhatsApp(
    @Body() connectDto: ConnectWhatsAppDto,
    @CurrentUser() user: User,
  ) {
    await this.socialAccountsService.assertCanConnectTo(user, user.organizationId, connectDto.clientId);
    return this.socialAccountsService.connectWhatsApp(
      connectDto,
      user.organizationId,
      connectDto.clientId,
    );
  }

  @Post(':platform/manual-connect')
  @RequirePermissions('social_accounts:write')
  @ApiOperation({ summary: 'Manually connect account with access token' })
  @ApiResponse({ status: 201, description: 'Account connected successfully' })
  async manualConnect(
    @Param('platform') platform: string,
    @Body() connectDto: ConnectAccountDto,
    @CurrentUser() user: User,
  ) {
    return this.socialAccountsService.manualConnect(
      platform,
      connectDto,
      user.organizationId,
      connectDto.clientId,
    );
  }

  @Post(':id/refresh')
  @RequirePermissions('social_accounts:update')
  @ApiOperation({ summary: 'Refresh access token for an account' })
  @ApiResponse({ status: 200, description: 'Token refreshed successfully' })
  async refreshToken(@Param('id') id: string, @CurrentUser() user: User) {
    return this.socialAccountsService.refreshToken(id, user.organizationId);
  }

  @Post(':id/sync')
  @RequirePermissions('social_accounts:update')
  @ApiOperation({ summary: 'Sync account data (followers, profile, etc.)' })
  @ApiResponse({ status: 200, description: 'Account synced successfully' })
  async syncAccount(@Param('id') id: string, @CurrentUser() user: User) {
    await this.socialAccountsService.assertWithinPlan(id, user.organizationId);
    const creditCost = await this.resolveSyncCreditCost(user.organizationId, 1);

    const result = await this.socialAccountsService.syncAccount(id, user.organizationId);
    if (creditCost > 0) {
      await this.credits.deductCredits(
        user.organizationId,
        creditCost,
        TransactionReason.API_CALL,
        user.id,
        'Extra channel profile sync',
        { socialAccountId: id },
      );
    }
    await this.limits.recordSyncRun({
      organizationId: user.organizationId,
      socialAccountId: id,
      userId: user.id,
      trigger: 'manual',
      scope: 'account',
      kind: 'profile',
      accountsSynced: 1,
    });
    return { ...result, creditsUsed: creditCost };
  }

  @Post(':id/sync-posts')
  @RequirePermissions('social_accounts:update')
  @ApiOperation({ summary: 'Sync posts from platform and import analytics' })
  @ApiResponse({ status: 200, description: 'Posts synced successfully' })
  async syncPlatformPosts(
    @Param('id') id: string,
    @Body() syncPostsDto: SyncPostsDto,
    @CurrentUser() user: User,
  ) {
    await this.socialAccountsService.assertWithinPlan(id, user.organizationId);
    const days = syncPostsDto.days || 30;
    const creditCost = await this.resolveSyncCreditCost(user.organizationId, days);

    const result = await this.socialAccountsService.syncPlatformPosts(
      id,
      user.organizationId,
      days,
      user.id,
    );
    if (creditCost > 0) {
      await this.credits.deductCredits(
        user.organizationId,
        creditCost,
        TransactionReason.API_CALL,
        user.id,
        `Channel sync (${days} day${days === 1 ? '' : 's'})`,
        { socialAccountId: id, days },
      );
    }
    await this.limits.recordSyncRun({
      organizationId: user.organizationId,
      socialAccountId: id,
      userId: user.id,
      trigger: 'manual',
      scope: 'account',
      kind: 'posts',
      accountsSynced: 1,
      postsImported: (result as any)?.postsImported ?? 0,
    });
    return { ...(result as Record<string, any>), creditsUsed: creditCost };
  }

  @Post(':id/validate')
  @RequirePermissions('social_accounts:update')
  @ApiOperation({ summary: 'Validate if account token is still valid' })
  @ApiResponse({ status: 200, description: 'Validation result' })
  async validateAccount(@Param('id') id: string, @CurrentUser() user: User) {
    const isValid = await this.socialAccountsService.validateToken(id, user.organizationId);
    return { valid: isValid };
  }

  @Delete(':id')
  @RequirePermissions('social_accounts:delete')
  @ApiOperation({ summary: 'Disconnect a social account' })
  @ApiResponse({ status: 200, description: 'Account disconnected successfully' })
  async disconnectAccount(@Param('id') id: string, @CurrentUser() user: User) {
    await this.socialAccountsService.disconnectAccount(id, user.organizationId);
    return { message: 'Account disconnected successfully' };
  }

  /**
   * Follower and engagement growth per channel over a window.
   *
   * Deltas come from daily snapshots, so a channel connected today has no history yet and
   * reports a change of null rather than zero — "we do not know" and "it did not move"
   * are different answers and the UI needs to tell them apart.
   */
  @Get('growth')
  @ApiOperation({ summary: 'Follower and engagement growth per connected channel' })
  async getGrowth(@CurrentUser() user: User, @Query('days') days?: string) {
    return this.channelInsights.getGrowthReport(
      user.organizationId,
      days ? parseInt(days, 10) : 30,
    );
  }

  /**
   * Capture today's numbers now instead of waiting for the nightly job.
   *
   * Mostly for the first run: until one snapshot exists there is nothing to compare
   * against, and a brand new deployment would show an empty growth widget for a day.
   */
  @Post('snapshot')
  @RequirePermissions('social_accounts:update')
  @ApiOperation({ summary: "Record today's follower and engagement figures now" })
  async captureSnapshot(@CurrentUser() user: User) {
    await this.limits.assertSyncQuota(user.organizationId);

    const result = await this.channelInsights.syncOrganization(user.organizationId);
    await this.limits.recordSyncRun({
      organizationId: user.organizationId,
      userId: user.id,
      trigger: 'manual',
      scope: 'organization',
      kind: 'snapshot',
      accountsSynced: result.synced,
    });
    return result;
  }

  /**
   * One channel's follower history, plus the window before it to compare against.
   *
   * Declared before the ':id' route below, or Nest would read "followers" as an id.
   */
  /**
   * Record this channel's audience figures now.
   *
   * The nightly job builds the history, but a chart needs two points, so a channel
   * connected today shows nothing for a day. Capturing on demand — and on every
   * manual sync — is what lets the line start the moment somebody looks.
   */
  @Post(':id/snapshot')
  @RequirePermissions('social_accounts:update')
  @ApiOperation({ summary: "Capture this channel's follower figures now" })
  async captureAccountSnapshot(@Param('id') id: string, @CurrentUser() user: User) {
    await this.socialAccountsService.assertWithinPlan(id, user.organizationId);
    // Allow the snapshot alongside a credit-funded sync without double-charging;
    // still block if both daily quota and credits are exhausted.
    await this.resolveSyncCreditCost(user.organizationId, 1);

    const account = await this.socialAccountsService.getAccount(id, user.organizationId);
    const result = await this.channelInsights.syncAccount(account as any);
    await this.limits.recordSyncRun({
      organizationId: user.organizationId,
      socialAccountId: id,
      userId: user.id,
      trigger: 'manual',
      scope: 'account',
      kind: 'snapshot',
      accountsSynced: result ? 1 : 0,
      status: result ? 'succeeded' : 'failed',
    });
    return result;
  }

  @Get(':id/followers')
  @ApiOperation({ summary: 'Follower history for one channel, with the previous period' })
  async getFollowerSeries(
    @Param('id') id: string,
    @CurrentUser() user: User,
    @Query('days') days?: string,
  ) {
    await this.socialAccountsService.assertWithinPlan(id, user.organizationId);
    const parsedDays = days ? parseInt(days, 10) : 30;
    const safeDays = Number.isFinite(parsedDays) && parsedDays > 0 ? parsedDays : 30;
    return this.channelInsights.getFollowerSeries(
      user.organizationId,
      id,
      safeDays,
    );
  }

  @Get('sync/quota')
  @ApiOperation({ summary: "What is left of today's sync allowance" })
  async getSyncQuota(@CurrentUser() user: User) {
    return this.limits.syncQuota(user.organizationId);
  }

  @Patch(':id/client')
  @RequirePermissions('social_accounts:update')
  @ApiOperation({ summary: 'Assign or unassign a social account to a client' })
  async assignAccountClient(
    @Param('id') id: string,
    @Body() body: { clientId?: string | null },
    @CurrentUser() user: User,
  ) {
    return this.socialAccountsService.assignClient(
      id,
      user.organizationId,
      body?.clientId ?? null,
    );
  }

  @Get('tiktok/commercial-music')
  @ApiOperation({ summary: 'Fetch trending tracks from TikTok Commercial Music Library (discovery.cml.read)' })
  @ApiResponse({ status: 200, description: 'Trending Commercial Music Library tracks with song_clip_id' })
  async getTikTokCommercialMusic(
    @Query('genre') genre?: string,
    @Query('countryCode') countryCode?: string,
    @Query('dateRange') dateRange?: '1DAY' | '7DAY' | '30DAY' | '90DAY',
  ) {
    return this.socialAccountsService.getTikTokCommercialMusic({
      genre,
      countryCode,
      dateRange,
    });
  }

  @Get(':id/tiktok-creator-info')
  @ApiOperation({ summary: 'Query TikTok creator_info for the post composer' })
  @ApiResponse({ status: 200, description: 'TikTok creator info and allowed privacy/interaction options' })
  async getTikTokCreatorInfo(@Param('id') id: string, @CurrentUser() user: User) {
    return this.socialAccountsService.getTikTokCreatorInfo(id, user.organizationId);
  }

  @Get(':id/pinterest-boards')
  @ApiOperation({ summary: 'List Pinterest boards for a connected Pinterest account' })
  @ApiResponse({ status: 200, description: 'Pinterest boards and default board ID' })
  async getPinterestBoards(@Param('id') id: string, @CurrentUser() user: User) {
    return this.socialAccountsService.getPinterestBoards(id, user.organizationId);
  }

  @Post(':id/pinterest-boards')
  @RequirePermissions('posts:write')
  @ApiOperation({ summary: 'Create a new Pinterest board on a connected Pinterest account' })
  @ApiResponse({ status: 201, description: 'Created Pinterest board' })
  async createPinterestBoard(
    @Param('id') id: string,
    @Body() dto: CreatePinterestBoardDto,
    @CurrentUser() user: User,
  ) {
    return this.socialAccountsService.createPinterestBoard(id, user.organizationId, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get single social account details' })
  @ApiResponse({ status: 200, description: 'Account details' })
  async getAccount(@Param('id') id: string, @CurrentUser() user: User) {
    return this.socialAccountsService.getAccount(id, user.organizationId);
  }

  @Post('sync/all')
  @RequirePermissions('social_accounts:update')
  @ApiOperation({ summary: "Sync every social account in the caller's organization" })
  @ApiResponse({ status: 200, description: 'Sync completed for all accounts' })
  async syncAllAccounts(@CurrentUser() user: User) {
    await this.limits.assertSyncQuota(user.organizationId);

    const result = await this.socialAccountsScheduler.syncAllAccounts(user.organizationId);
    await this.limits.recordSyncRun({
      organizationId: user.organizationId,
      userId: user.id,
      trigger: 'manual',
      scope: 'organization',
      kind: 'profile',
      accountsSynced: result.success,
    });
    return {
      message: 'Account sync completed',
      ...result,
    };
  }

  @Post('sync/all-posts')
  @RequirePermissions('social_accounts:update')
  @ApiOperation({ summary: "Sync posts from every account in the caller's organization" })
  @ApiResponse({ status: 200, description: 'Post sync completed for all accounts' })
  async syncAllPosts(@CurrentUser() user: User) {
    await this.limits.assertSyncQuota(user.organizationId);

    const result = await this.socialAccountsScheduler.syncAllAccountPosts(user.organizationId);
    await this.limits.recordSyncRun({
      organizationId: user.organizationId,
      userId: user.id,
      trigger: 'manual',
      scope: 'organization',
      kind: 'posts',
      accountsSynced: result.success,
    });
    return {
      message: 'Post sync completed for all accounts',
      ...result,
    };
  }

  // Both shapes are in use: the social-accounts page posts to the bare path,
  // a client page appends the client id. Either way the caller's organization
  // is what gets synced.
  @Post(['sync/organization', 'sync/organization/:clientId'])
  @RequirePermissions('social_accounts:update')
  @ApiOperation({ summary: "Sync all social accounts for the caller's organization" })
  @ApiResponse({ status: 200, description: 'Sync completed' })
  async syncOrganizationAccounts(@CurrentUser() user: User) {
    await this.limits.assertSyncQuota(user.organizationId);

    const result = await this.socialAccountsScheduler.syncAllAccounts(user.organizationId);
    await this.limits.recordSyncRun({
      organizationId: user.organizationId,
      userId: user.id,
      trigger: 'manual',
      scope: 'organization',
      kind: 'profile',
      accountsSynced: result.success,
    });
    return {
      message: 'Organization account sync completed',
      ...result,
    };
  }
}
