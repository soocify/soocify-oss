import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiExcludeEndpoint, ApiResponse } from '@nestjs/swagger';
import { LinksService } from './links.service';
import { LinkSettings } from './entities/link-settings.entity';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';

@ApiTags('links')
@Controller('links')
@UseGuards(JwtAuthGuard, RoleGuard, PermissionsGuard)
@ApiBearerAuth()
export class LinksController {
  constructor(private readonly linksService: LinksService) {}

  @Get()
  @RequirePermissions('links:read')
  @ApiOperation({ summary: 'Short links and how often they have been followed' })
  list(@CurrentUser() user: User) {
    return this.linksService.list(user.organizationId);
  }

  @Post()
  @RequirePermissions('links:write')
  @ApiOperation({ summary: 'Shorten a URL' })
  @ApiResponse({ status: 201, description: 'The short link, ready to paste' })
  create(
    @CurrentUser() user: User,
    @Body() body: { url: string; label?: string; postId?: string; applyUtm?: boolean },
  ) {
    return this.linksService.create(user.organizationId, body, user.id);
  }

  @Delete(':id')
  @RequirePermissions('links:delete')
  @ApiOperation({ summary: 'Delete a short link' })
  remove(@CurrentUser() user: User, @Param('id') id: string) {
    return this.linksService.remove(user.organizationId, id);
  }

  @Get('settings/current')
  @RequirePermissions('links:read')
  @ApiOperation({ summary: 'How links are handled when a post publishes' })
  settings(@CurrentUser() user: User) {
    return this.linksService.getSettings(user.organizationId);
  }

  @Patch('settings/current')
  @RequirePermissions('links:update')
  @ApiOperation({ summary: 'Change UTM defaults and link shortening' })
  updateSettings(@CurrentUser() user: User, @Body() body: Partial<LinkSettings>) {
    return this.linksService.updateSettings(user.organizationId, body);
  }
}

/**
 * The public side of a short link.
 *
 * Deliberately outside the API prefix and unauthenticated — it is followed by
 * whoever clicked, not by the app. A code that does not resolve goes to the
 * marketing site rather than showing a bare error page.
 */
@Controller()
export class ShortLinkRedirectController {
  constructor(private readonly linksService: LinksService) {}

  @Get('s/:code')
  @ApiExcludeEndpoint()
  async follow(@Param('code') code: string, @Res() res: Response) {
    const target = await this.linksService.resolve(code);

    if (!target) {
      const fallback = process.env.FRONTEND_URL || 'https://soocify.com';
      return res.redirect(302, fallback);
    }

    // 302: the destination can change (a campaign gets re-pointed), and a browser
    // that cached a 301 would never come back to find out.
    return res.redirect(302, target);
  }
}
