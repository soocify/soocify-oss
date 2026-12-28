import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * One thing an account did.
 *
 * A person always sees their whole history, across every workspace. Each row
 * also notes the workspace the action happened in, so that workspace's owner can
 * read what was done in their organization (rows from before that column have
 * none and stay private to the person).
 *
 * Distinct from `audit_logs`, which records only what platform staff change and
 * exists to reconstruct the platform reaching into a customer's account. This
 * is the opposite view: what you yourself did, readable by you whatever your
 * role.
 */
@Entity('user_activities')
@Index('idx_user_activities_user_created', ['userId', 'createdAt'])
@Index('idx_user_activities_org_created', ['organizationId', 'createdAt'])
export class UserActivity extends BaseEntity {
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  /** The workspace the action was taken in; null for rows recorded before this existed. */
  @Column({ type: 'uuid', name: 'organization_id', nullable: true })
  organizationId: string | null;

  @Column({ type: 'varchar', length: 10 })
  method: string;

  /** Route path with the global prefix stripped, e.g. `posts/:id`. */
  @Column({ type: 'varchar', length: 200 })
  path: string;

  /** `POST posts/:id` — what to show in a list. */
  @Column({ type: 'varchar', length: 220 })
  action: string;

  /** First path segment: posts, media, social-accounts… */
  @Column({ type: 'varchar', length: 60, name: 'entity_type', nullable: true })
  entityType: string | null;

  /** Not typed as uuid: plenty of routes are keyed by slug or code. */
  @Column({ type: 'varchar', length: 100, name: 'entity_id', nullable: true })
  entityId: string | null;

  @Column({ type: 'int', name: 'status_code', nullable: true })
  statusCode: number | null;

  @Column({ type: 'inet', name: 'ip_address', nullable: true })
  ipAddress: string | null;

  @Column({ type: 'varchar', length: 300, name: 'user_agent', nullable: true })
  userAgent: string | null;

  /** Redacted, truncated summary of what was sent. */
  @Column({ type: 'jsonb', nullable: true })
  details: Record<string, any> | null;
}
