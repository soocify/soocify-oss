import {
  Controller,
  Get,
  Param,
  Query,
  Res,
  Headers,
  UseGuards,
  NotFoundException,
} from '@nestjs/common';
import { Response } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RoleGuard } from '../auth/guards/role.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { UserRole } from '../../common/enums';
import { EmailLogService, TRACKING_PIXEL } from './email-log.service';

/**
 * The open beacon.
 *
 * Public and unauthenticated by necessity — it is fetched by the recipient's
 * mail client, which carries no session. It answers with the pixel whatever
 * happens, including for an id that does not exist: a beacon that 404s tells a
 * scanner which ids are real.
 */
@ApiTags('email-logs')
@Controller('email-events')
export class EmailEventsController {
  constructor(private readonly emailLog: EmailLogService) {}

  @Public()
  @Get('open/:id.gif')
  async open(
    @Param('id') id: string,
    @Headers('user-agent') userAgent: string,
    @Res() res: Response,
  ) {
    // Fire and forget: the pixel must return fast, and a failed write is not
    // worth making the recipient's client wait for.
    this.emailLog.recordOpen(id, userAgent).catch(() => undefined);

    res.setHeader('Content-Type', 'image/gif');
    res.setHeader('Content-Length', TRACKING_PIXEL.length);
    // Without this the client caches the pixel and a second open never reaches us.
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.end(TRACKING_PIXEL);
  }
}

/**
 * Read-only view of the log for platform staff.
 *
 * Deliberately has no write route at all. Reading a message here cannot alter
 * its open figures — the preview is served with the beacon stripped out, so
 * there is nothing for an administrator's browser to fetch.
 */
@ApiTags('email-logs')
@Controller('platform-admin/email-logs')
@UseGuards(JwtAuthGuard, RoleGuard)
@Roles(UserRole.SUPER_ADMIN)
export class EmailLogController {
  constructor(private readonly emailLog: EmailLogService) {}

  @Get()
  @ApiOperation({ summary: 'Every email the system has sent' })
  async list(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('template') template?: string,
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('opened') opened?: string,
    @Query('organizationId') organizationId?: string,
  ) {
    return this.emailLog.list({
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 25,
      search,
      template,
      status,
      category,
      organizationId,
      opened: opened === undefined || opened === '' ? undefined : opened === 'true',
    });
  }

  @Get('stats')
  @ApiOperation({ summary: 'Sent / failed / opened counts' })
  async stats() {
    return this.emailLog.stats();
  }

  @Get('templates')
  @ApiOperation({ summary: 'Templates present in the log, for the filter' })
  async templates() {
    return this.emailLog.templates();
  }

  @Get(':id')
  @ApiOperation({ summary: 'One message, rendered without its tracking pixel' })
  async detail(@Param('id') id: string) {
    const log = await this.emailLog.detail(id);
    if (!log) throw new NotFoundException('Email not found');
    return log;
  }
}
