import { Body, Controller, Get, HttpCode, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { OAuthError, OAuthService } from './oauth.service';

/**
 * Discovery documents, served at the origin root where OAuth clients look for
 * them (excluded from the API prefix in main.ts).
 *
 * Both answer through @Res so the response interceptor's envelope never wraps
 * them: a client reads these fields at the top level or not at all.
 */
@ApiExcludeController()
@Controller('.well-known')
export class OAuthDiscoveryController {
  constructor(private readonly oauth: OAuthService) {}

  // The suffixed form is what a client builds from the MCP URL's path; the bare
  // one is what it falls back to.
  @Get(['oauth-protected-resource', 'oauth-protected-resource/*path'])
  protectedResource(@Res() response: Response) {
    response.json(this.oauth.protectedResourceMetadata());
  }

  @Get(['oauth-authorization-server', 'oauth-authorization-server/*path', 'openid-configuration'])
  authorizationServer(@Res() response: Response) {
    response.json(this.oauth.authorizationServerMetadata());
  }
}

/**
 * The API host's icon, which connector UIs show next to the server's name.
 * Without it they fall back to whatever the parent domain serves.
 */
@ApiExcludeController()
@Controller()
export class FaviconController {
  @Get('favicon.ico')
  favicon(@Res() response: Response) {
    const frontend = String(process.env.FRONTEND_URL || 'https://soocify.com').replace(/\/+$/, '');
    response.setHeader('Cache-Control', 'public, max-age=86400');
    response.redirect(301, `${frontend}/favicon.ico`);
  }
}

@ApiExcludeController()
@Controller('oauth')
export class OAuthController {
  constructor(
    private readonly oauth: OAuthService,
    private readonly subscriptionLimits: SubscriptionLimitsService,
  ) {}

  /** Dynamic client registration (RFC 7591). Public: it grants nothing by itself. */
  @Post('register')
  register(@Body() body: any, @Res() response: Response) {
    this.answer(response, 201, () => this.oauth.register(body));
  }

  /** Code for a key (RFC 6749 §4.1.3, with PKCE). Public: the code is the credential. */
  @Post('token')
  async token(@Body() body: any, @Res() response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    try {
      response.status(200).json(await this.oauth.exchange(body));
    } catch (error) {
      this.fail(response, error);
    }
  }

  /** For the consent screen: who is asking, and for what. */
  @Get('authorize-info')
  @UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
  @RequirePermissions('developer:manage')
  describe(
    @CurrentUser() user: User,
    @Query('client_id') clientId: string,
    @Query('redirect_uri') redirectUri: string,
  ) {
    return this.oauth.describeRequest(user.organizationId, clientId, redirectUri);
  }

  /** The person clicked Allow. Same permission and plan check as creating a key by hand. */
  @Post('authorize')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
  @RequirePermissions('developer:manage')
  async approve(
    @CurrentUser() user: User,
    @Body()
    body: {
      client_id: string;
      redirect_uri: string;
      code_challenge: string;
      code_challenge_method?: string;
      state?: string;
    },
  ) {
    await this.subscriptionLimits.assertCapability(user.organizationId, 'hasApiAccess', 'API access');
    return this.oauth.approve(user.organizationId, user.id, body);
  }

  private answer(response: Response, status: number, work: () => unknown) {
    try {
      response.status(status).json(work());
    } catch (error) {
      this.fail(response, error);
    }
  }

  private fail(response: Response, error: unknown) {
    if (error instanceof OAuthError) {
      response.status(400).json({ error: error.code, error_description: error.description });
      return;
    }
    response.status(500).json({ error: 'server_error', error_description: 'Something went wrong.' });
  }
}
