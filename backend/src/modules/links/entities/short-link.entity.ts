import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';

/**
 * A short link, and the clicks that came back through it.
 *
 * Posting a raw campaign URL wastes characters on platforms that count them and
 * tells you nothing about what people did. A short link costs a few characters,
 * survives being copied around, and counts every visit.
 */
@Entity('short_links')
@Index('idx_short_links_organization', ['organizationId'])
export class ShortLink extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  /** The path segment: /s/<code>. Unique across the platform. */
  @Column({ type: 'varchar', length: 32, unique: true })
  code: string;

  /** Where it sends people, UTM parameters already applied. */
  @Column({ type: 'text', name: 'target_url' })
  targetUrl: string;

  /** The URL as it was given, before decoration — shown when editing. */
  @Column({ type: 'text', nullable: true, name: 'original_url' })
  originalUrl: string | null;

  /** The post it was created for, when it came from one. */
  @Column({ type: 'uuid', nullable: true, name: 'post_id' })
  postId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  label: string | null;

  @Column({ type: 'int', default: 0, name: 'click_count' })
  clickCount: number;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_clicked_at' })
  lastClickedAt: Date | null;

  @Column({ type: 'boolean', default: true, name: 'is_active' })
  isActive: boolean;

  @Column({ type: 'uuid', nullable: true, name: 'created_by_id' })
  createdById: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by_id' })
  createdBy: User | null;
}
