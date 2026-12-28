import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OrganizationBranding } from './branding.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { UpdateBrandingDto } from './dto/update-branding.dto';

/** What a client needs to render an organization's branding. */
export interface PublicBranding {
  productName: string;
  logoUrl: string | null;
  primaryColor: string | null;
  accentColor: string | null;
  hidePlatformBranding: boolean;
}

@Injectable()
export class BrandingService {
  private readonly logger = new Logger(BrandingService.name);

  constructor(
    @InjectRepository(OrganizationBranding)
    private readonly brandingRepository: Repository<OrganizationBranding>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
  ) {}

  /** Branding for an organization, created empty on first ask. */
  async get(organizationId: string): Promise<OrganizationBranding> {
    const existing = await this.brandingRepository.findOne({ where: { organizationId } });
    if (existing) return existing;

    return this.brandingRepository.save(
      this.brandingRepository.create({ organizationId }),
    );
  }

  async update(organizationId: string, input: UpdateBrandingDto) {
    const branding = await this.get(organizationId);

    // A changed sending address has to be proved again: verification belongs to
    // the address, not to the organization.
    if (input.emailFromAddress && input.emailFromAddress !== branding.emailFromAddress) {
      branding.emailDomainVerified = false;
    }
    if (input.customDomain && input.customDomain !== branding.customDomain) {
      branding.customDomainVerified = false;
    }

    if (input.primaryColor && !/^#[0-9a-f]{6}$/i.test(input.primaryColor)) {
      throw new BadRequestException('Colours are six-digit hex, like #1976d2');
    }
    if (input.accentColor && !/^#[0-9a-f]{6}$/i.test(input.accentColor)) {
      throw new BadRequestException('Accent colour must be six-digit hex, like #1976d2');
    }
    for (const url of [input.logoUrl, input.videoLogoUrl]) {
      if (!url) continue;
      let validLogo = false;
      try {
        const parsed = new URL(url);
        validLogo = parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        validLogo = false;
      }
      if (!validLogo) {
        throw new BadRequestException('Logo URL must be a valid http(s) URL');
      }
    }

    Object.assign(branding, {
      productName: input.productName ?? branding.productName,
      logoUrl: input.logoUrl ?? branding.logoUrl,
      primaryColor: input.primaryColor ?? branding.primaryColor,
      accentColor: input.accentColor ?? branding.accentColor,
      emailFromName: input.emailFromName ?? branding.emailFromName,
      emailFromAddress: input.emailFromAddress ?? branding.emailFromAddress,
      emailFooter: input.emailFooter ?? branding.emailFooter,
      customDomain: input.customDomain ?? branding.customDomain,
      hidePlatformBranding: input.hidePlatformBranding ?? branding.hidePlatformBranding,
      videoLogoUrl: input.videoLogoUrl ?? branding.videoLogoUrl,
      videoLogoPosition: input.videoLogoPosition ?? branding.videoLogoPosition,
      videoLogoOpacity: input.videoLogoOpacity ?? branding.videoLogoOpacity,
      videoFont: input.videoFont ?? branding.videoFont,
      videoTextColor: input.videoTextColor ?? branding.videoTextColor,
      videoCaptionBackground: input.videoCaptionBackground ?? branding.videoCaptionBackground,
      videoCta: input.videoCta ?? branding.videoCta,
      videoOutroEnabled: input.videoOutroEnabled ?? branding.videoOutroEnabled,
      videoOutroSeconds: input.videoOutroSeconds ?? branding.videoOutroSeconds,
    });

    return this.brandingRepository.save(branding);
  }

  /**
   * The DNS a customer has to add before their own domain or sending address
   * works. Returned rather than described in a support article, so the values are
   * the real ones for this organization.
   */
  async dnsInstructions(organizationId: string) {
    const branding = await this.get(organizationId);
    const appHost = new URL(process.env.FRONTEND_URL || 'https://soocify.com').host;

    return {
      customDomain: branding.customDomain
        ? [
            {
              type: 'CNAME',
              host: branding.customDomain,
              value: appHost,
              purpose: 'Points your domain at the app',
            },
          ]
        : [],
      email: branding.emailFromAddress
        ? [
            {
              type: 'TXT',
              host: `_soocify.${branding.emailFromAddress.split('@')[1]}`,
              value: `soocify-verification=${organizationId}`,
              purpose: 'Proves you control the domain you want to send from',
            },
          ]
        : [],
      note: 'DNS changes can take up to an hour to propagate. Nothing changes for your customers until verification passes.',
    };
  }

  /**
   * Branding by hostname, for a client that has been reached on a custom domain
   * and does not yet know whose it is.
   */
  async byDomain(host: string): Promise<PublicBranding | null> {
    const branding = await this.brandingRepository.findOne({
      where: { customDomain: host.toLowerCase(), customDomainVerified: true },
    });

    if (!branding) return null;

    return this.toPublic(branding);
  }

  async publicFor(organizationId: string): Promise<PublicBranding> {
    return this.toPublic(await this.get(organizationId));
  }

  private toPublic(branding: OrganizationBranding): PublicBranding {
    return {
      productName: branding.productName || 'Soocify',
      logoUrl: branding.logoUrl,
      primaryColor: branding.primaryColor,
      accentColor: branding.accentColor,
      hidePlatformBranding: branding.hidePlatformBranding,
    };
  }

  /**
   * How email for this organization should be signed.
   *
   * An unverified address is ignored rather than used: mail sent as a domain we
   * cannot prove we may use is spam-filtered, and it damages deliverability for
   * every other organization sending through the same infrastructure.
   */
  async mailIdentity(organizationId: string): Promise<{
    from?: string;
    footer?: string;
    appName?: string;
    logoUrl?: string;
    accent?: string;
  }> {
    const branding = await this.brandingRepository.findOne({ where: { organizationId } });
    const organization = await this.organizationRepository.findOne({ where: { id: organizationId } });

    // The logo an organization already uploaded is the one it expects to see on
    // its invoices. Branding overrides it; nothing else has to be filled in.
    const logoUrl = branding?.logoUrl || organization?.logoUrl || undefined;

    if (!branding) return { logoUrl };

    const name = branding.emailFromName || branding.productName;
    const usable = branding.emailDomainVerified ? branding.emailFromAddress : null;

    return {
      from: usable ? `${name || 'Soocify'} <${usable}>` : undefined,
      footer: branding.emailFooter || undefined,
      appName: branding.productName || undefined,
      // The banner shows the organization's own mark where it has one, which is
      // what white-labelling means in an inbox — a wordmark in text is not it.
      logoUrl,
      accent: branding.primaryColor || undefined,
    };
  }
}
