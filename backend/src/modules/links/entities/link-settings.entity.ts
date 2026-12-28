import { Entity, Column, ManyToOne, JoinColumn } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * How an organization wants links handled when a post goes out.
 *
 * The templates take `{platform}`, `{category}` and `{post}`, filled in as each
 * post publishes — that is what makes the campaign readable in analytics without
 * anyone typing UTM parameters by hand, ever.
 */
@Entity('link_settings')
export class LinkSettings extends BaseEntity {
  @Column({ type: 'uuid', unique: true, name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  /** Replace links in published posts with short links that count clicks. */
  @Column({ type: 'boolean', default: false, name: 'auto_shorten' })
  autoShorten: boolean;

  /** Append UTM parameters to links in published posts. */
  @Column({ type: 'boolean', default: false, name: 'auto_utm' })
  autoUtm: boolean;

  @Column({ type: 'varchar', length: 120, nullable: true, name: 'utm_source' })
  utmSource: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true, name: 'utm_medium' })
  utmMedium: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true, name: 'utm_campaign' })
  utmCampaign: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true, name: 'utm_content' })
  utmContent: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true, name: 'utm_term' })
  utmTerm: string | null;
}
