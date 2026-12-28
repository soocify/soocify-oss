import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * A saved group of accounts that are posted to together, e.g. "Brand – all
 * networks" or "Short video". Picking a set in the composer selects every
 * account in it at once.
 */
@Entity('social_sets')
@Index('idx_social_sets_org', ['organizationId'])
export class SocialSet extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  /** Agencies keep a client's sets apart from everyone else's. */
  @Column({ type: 'uuid', name: 'client_id', nullable: true })
  clientId: string | null;

  @Column({ type: 'varchar', length: 80 })
  name: string;

  /** A colour dot so sets are told apart at a glance. */
  @Column({ type: 'varchar', length: 20, default: '#F97316' })
  color: string;

  @Column({ type: 'varchar', length: 8, nullable: true })
  emoji: string | null;

  @Column({ type: 'uuid', array: true, name: 'account_ids', default: () => "'{}'" })
  accountIds: string[];

  @Column({ type: 'int', name: 'sort_order', default: 0 })
  sortOrder: number;

  @Column({ type: 'uuid', name: 'created_by_id', nullable: true })
  createdById: string | null;
}
