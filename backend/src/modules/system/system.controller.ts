import { Controller, Get, NotFoundException, Query } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Organization } from '../organizations/entities/organization.entity';
import { Public } from '../auth/decorators/public.decorator';

@ApiTags('System')
@Controller('system')
export class SystemController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
  ) {}

  /**
   * Whether a hostname belongs to us, for the edge proxy's on-demand certificates.
   *
   * Only white-labelled customer domains reach this: our own names are on
   * Cloudflare and get their certificates over DNS-01. Caddy asks before issuing
   * for anything else, because without the gate anyone who points a DNS record at
   * the server could make us request certificates on their behalf until Let's
   * Encrypt rate-limits the account.
   *
   * Answers 200 for a verified custom domain, and 404 for anything else — which is
   * how Caddy reads "do not issue".
   */
  @Public()
  // Caddy asks this before issuing any certificate, and it asks often: every
  // connection to the catch-all site with an unrecognised hostname triggers one,
  // including the scans that arrive at any public address. Rate-limiting it turns
  // those into 429s, and a 429 is not the 404 that means "do not issue" — so Caddy
  // keeps retrying and the log fills with our own refusals.
  @SkipThrottle()
  @Get('known-host')
  async knownHost(@Query('domain') domain?: string) {
    const host = (domain || '').trim().toLowerCase();
    if (!host) throw new NotFoundException();

    // Only a hostname can be a customer domain. An IP address reaching here means
    // something connected to the catch-all without SNI — a health check, a scanner,
    // or another container — and there is no certificate to issue for it.
    const isHostname = /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host);
    if (!isHostname) throw new NotFoundException();

    // A white-labelled domain, but only once its DNS has been verified. Anything
    // under our own root is served by the certificates Caddy already holds and
    // never reaches this endpoint.
    const branded = await this.organizationRepository
      .createQueryBuilder('organization')
      .innerJoin('organization_branding', 'branding', 'branding.organization_id = organization.id')
      .where('LOWER(branding.custom_domain) = :host', { host })
      .andWhere('branding.custom_domain_verified = true')
      .getOne();

    if (branded) return { host, known: true };

    throw new NotFoundException();
  }

  /**
   * Whether the app is actually working, not merely reachable.
   *
   * Public, because a status indicator that needs a session cannot tell you anything
   * when the thing that is broken is the session. The database is the one dependency
   * whose absence makes every other answer wrong, so that is what is checked.
   */
  @Public()
  @Get('health')
  @ApiOperation({ summary: 'Service status' })
  async health() {
    let database = false;
    try {
      await this.dataSource.query('SELECT 1');
      database = true;
    } catch {
      database = false;
    }

    return {
      status: database ? 'operational' : 'degraded',
      database,
      uptimeSeconds: Math.round(process.uptime()),
      checkedAt: new Date().toISOString(),
    };
  }
}
