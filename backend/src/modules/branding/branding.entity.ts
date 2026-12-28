import { Entity, Column, ManyToOne, JoinColumn } from 'typeorm';
import { BaseEntity } from '../../common/entities/base.entity';
import { Organization } from '../organizations/entities/organization.entity';

/**
 * What an organization's Soocify looks like and signs itself as.
 *
 * White-labelling is mostly a promise to the customer's own customers: an agency
 * sending an approval request wants it to come from the agency, not from us. The
 * settings that matter are therefore the ones a client sees — the name on the
 * email, the address it comes from, the logo above it.
 */
@Entity('organization_branding')
export class OrganizationBranding extends BaseEntity {
  @Column({ type: 'uuid', unique: true, name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  /** Shown instead of "Soocify" in the app and in emails. */
  @Column({ type: 'varchar', length: 120, nullable: true, name: 'product_name' })
  productName: string | null;

  @Column({ type: 'text', nullable: true, name: 'logo_url' })
  logoUrl: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true, name: 'primary_color' })
  primaryColor: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true, name: 'accent_color' })
  accentColor: string | null;

  /** The name transactional email is signed with. */
  @Column({ type: 'varchar', length: 120, nullable: true, name: 'email_from_name' })
  emailFromName: string | null;

  /**
   * The address it comes from.
   *
   * Only used once the domain is verified: sending as a domain we cannot prove we
   * are allowed to use gets the mail spam-filtered, and takes the sending
   * reputation of everyone else on the platform down with it.
   */
  @Column({ type: 'varchar', length: 255, nullable: true, name: 'email_from_address' })
  emailFromAddress: string | null;

  @Column({ type: 'boolean', default: false, name: 'email_domain_verified' })
  emailDomainVerified: boolean;

  /** Replaces the "automated message from Soocify" line at the foot of emails. */
  @Column({ type: 'text', nullable: true, name: 'email_footer' })
  emailFooter: string | null;

  /** The customer's own domain for the app, once they point DNS at us. */
  @Column({ type: 'varchar', length: 255, nullable: true, name: 'custom_domain' })
  customDomain: string | null;

  @Column({ type: 'boolean', default: false, name: 'custom_domain_verified' })
  customDomainVerified: boolean;

  /** Hide "powered by Soocify" — the point of paying for white-label. */
  @Column({ type: 'boolean', default: false, name: 'hide_platform_branding' })
  hidePlatformBranding: boolean;

  // ---------------------------------------------------------------------------
  // Video brand kit
  //
  // The same row rather than a table of its own: a client has one identity, and
  // splitting it across two places is how a logo gets changed in one and not the
  // other. These are the fields a render needs that an email does not.
  //
  // Read at render time, never baked in at upload. Change a colour and the next
  // video is correct; bake it in and every existing draft has to be re-cut.
  // ---------------------------------------------------------------------------

  /**
   * The logo as it goes on a video, which is rarely the one that goes on a
   * login page: it has to hold up over moving footage, so it wants to be a
   * transparent PNG, usually the light version. Falls back to logoUrl.
   */
  @Column({ type: 'text', nullable: true, name: 'video_logo_url' })
  videoLogoUrl: string | null;

  /** Corner for the logo bug, or 'none' to leave it off by default. */
  @Column({ type: 'varchar', length: 12, default: 'none', name: 'video_logo_position' })
  videoLogoPosition: string;

  /** 0–100. A bug at full strength competes with the content. */
  @Column({ type: 'int', default: 85, name: 'video_logo_opacity' })
  videoLogoOpacity: number;

  /** Key into the editor's font list, used for every new caption. */
  @Column({ type: 'varchar', length: 32, nullable: true, name: 'video_font' })
  videoFont: string | null;

  /** Text colour for captions, if the brand's is not the app's accent. */
  @Column({ type: 'varchar', length: 20, nullable: true, name: 'video_text_color' })
  videoTextColor: string | null;

  /** Plate behind a lower third. 'none' leaves captions unbacked. */
  @Column({ type: 'varchar', length: 20, nullable: true, name: 'video_caption_background' })
  videoCaptionBackground: string | null;

  /** The line the client always ends on — "Book now", "Link in bio". */
  @Column({ type: 'varchar', length: 120, nullable: true, name: 'video_cta' })
  videoCta: string | null;

  @Column({ type: 'boolean', default: false, name: 'video_outro_enabled' })
  videoOutroEnabled: boolean;

  /** Seconds the clip is held on its last frame for the outro card. */
  @Column({ type: 'numeric', precision: 4, scale: 1, default: 2, name: 'video_outro_seconds' })
  videoOutroSeconds: number;
}
