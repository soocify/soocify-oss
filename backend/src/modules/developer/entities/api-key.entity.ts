import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';

/**
 * A key that lets something outside Soocify act on an organization's behalf.
 *
 * Only a hash is stored: the key itself is shown once, at creation, and cannot be
 * recovered afterwards. A database that leaks should not hand over working
 * credentials, and "we can't show it again" is the honest consequence of that.
 *
 * The prefix is kept in the clear so a key can be recognised in a list without
 * revealing it — `sk_live_a1b2…` next to "last used yesterday" is enough to know
 * which one to revoke.
 */
@Entity('api_keys')
@Index('idx_api_keys_organization', ['organizationId'])
@Index('idx_api_keys_hash', ['keyHash'])
export class ApiKey extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  /** SHA-256 of the key. Never the key. */
  @Column({ type: 'varchar', length: 64, unique: true, name: 'key_hash' })
  keyHash: string;

  /** The first characters, for telling keys apart in a list. */
  @Column({ type: 'varchar', length: 16, name: 'key_prefix' })
  keyPrefix: string;

  /**
   * What this key may do, as `resource:action` strings — the same vocabulary the
   * roles use, so a key is never able to do more than a person could.
   */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  scopes: string[];

  @Column({ type: 'boolean', default: true, name: 'is_active' })
  isActive: boolean;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_used_at' })
  lastUsedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'expires_at' })
  expiresAt: Date | null;

  @Column({ type: 'uuid', nullable: true, name: 'created_by_id' })
  createdById: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by_id' })
  createdBy: User | null;
}
