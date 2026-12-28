import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { UserRole } from '../../../common/enums';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * A role an organization can assign, define and edit.
 *
 * Replaces the fixed enum as the thing users are assigned to, without removing it. Every
 * role — including one a customer invents — declares the enum value it behaves as via
 * `baseRole`, which is what the existing `@Roles()` guards compare against. Fine-grained
 * access is decided by role_permissions, so a custom role can pass the coarse check for
 * "content_creator" while being granted or denied individual permissions on top.
 *
 * A row with no organization is a template. Templates are copied into an organization
 * when it is created, so editing "Manager" changes that customer's Manager and nobody
 * else's.
 */
@Entity('roles')
@Index('idx_roles_org', ['organizationId'])
export class Role extends BaseEntity {
  /** Null marks a system template rather than a role anyone is assigned. */
  @Column({ type: 'uuid', nullable: true, name: 'organization_id' })
  organizationId: string | null;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization | null;

  /** What the customer calls it. Editable, including on the seeded roles. */
  @Column({ type: 'varchar', length: 100 })
  name: string;

  /** Stable identifier within the organization; the seeded roles reuse the enum values. */
  @Column({ type: 'varchar', length: 100 })
  slug: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  /**
   * The enum value this role stands in for.
   *
   * Exists so 53 endpoints guarded by `@Roles()` keep working for custom roles. Choosing
   * it is choosing the ceiling of what the role can reach through those coarse checks.
   */
  @Column({ type: 'enum', enum: UserRole, default: UserRole.VIEWER, name: 'base_role' })
  baseRole: UserRole;

  /** Seeded from a template. Can be renamed and re-permissioned, but not deleted. */
  @Column({ type: 'boolean', default: false, name: 'is_system' })
  isSystem: boolean;

  /** Given to new members when no role is chosen. At most one per organization. */
  @Column({ type: 'boolean', default: false, name: 'is_default' })
  isDefault: boolean;

  @Column({ type: 'integer', default: 0, name: 'sort_order' })
  sortOrder: number;

  /**
   * Account types this role is offered to; null means all of them.
   *
   * "Client" is only meaningful to an agency, which has clients to give limited sight of
   * their own work. "Manager" assumes an approval chain, which a creator — a workspace
   * of one — does not have. Offering either where it does not apply is noise at best and
   * a way to mis-assign someone at worst.
   */
  @Column({ type: 'jsonb', nullable: true, name: 'applies_to_account_types' })
  appliesToAccountTypes: string[] | null;
}
