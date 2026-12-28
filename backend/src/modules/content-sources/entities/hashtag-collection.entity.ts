import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { Client } from '../../clients/entities/client.entity';

/**
 * A saved set of hashtags.
 *
 * Retyping the same fifteen tags is how they drift: one post says #socialmedia,
 * the next #SocialMedia, and the reporting stops adding up. A collection is the
 * same list every time, and counts how often it has been used.
 */
@Entity('hashtag_collections')
@Index('idx_hashtag_collections_organization', ['organizationId'])
export class HashtagCollection extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  /** Agencies keep a set per client. */
  @Column({ type: 'uuid', nullable: true, name: 'client_id' })
  clientId: string | null;

  @ManyToOne(() => Client, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'client_id' })
  client: Client | null;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  /** Stored without the leading '#', added back when they are inserted. */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  hashtags: string[];

  @Column({ type: 'int', default: 0, name: 'use_count' })
  useCount: number;
}
