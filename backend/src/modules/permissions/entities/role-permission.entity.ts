import { Entity, Column, ManyToOne, JoinColumn, Index, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { UserRole } from '../../../common/enums';
import { Permission } from './permission.entity';

// Database column names (snake_case)
type RolePermissionColumns = {
  readonly PERMISSION_ID: 'permission_id';
  readonly ORGANIZATION_ID: 'organization_id';
  readonly IS_GRANTED: 'is_granted';
};

const COLUMNS: RolePermissionColumns = {
  PERMISSION_ID: 'permission_id',
  ORGANIZATION_ID: 'organization_id',
  IS_GRANTED: 'is_granted',
};

@Entity('role_permissions')
@Unique(['role', 'permissionId', 'organizationId'])
@Index('idx_role_permissions_role', ['role'])
@Index('idx_role_permissions_org', ['organizationId'])
@Index('idx_role_permissions_is_granted', ['isGranted'])
@Index('idx_role_permissions_role_org_granted', ['role', 'organizationId', 'isGranted'])
@Index('idx_role_permissions_role_id_granted', ['roleId', 'isGranted'])
export class RolePermission extends BaseEntity {
  @Column({
    type: 'enum',
    enum: UserRole,
  })
  role: UserRole;

  /**
   * The role row this grant belongs to.
   *
   * Nullable because rows predating per-organization roles are keyed by the enum alone.
   * Resolution prefers this and falls back to `role`, which is what lets both forms
   * coexist while the enum is still in use.
   */
  @Column({ type: 'uuid', nullable: true, name: 'role_id' })
  roleId: string | null;

  @Column({ type: 'uuid', name: COLUMNS.PERMISSION_ID })
  permissionId: string;

  @Column({ type: 'uuid', nullable: true, name: COLUMNS.ORGANIZATION_ID })
  organizationId: string;

  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_GRANTED })
  isGranted: boolean;

  @Column({ type: 'jsonb', nullable: true, default: {} })
  conditions: Record<string, any>;

  @ManyToOne(() => Permission, (permission) => permission.rolePermissions)
  @JoinColumn({ name: COLUMNS.PERMISSION_ID })
  permission: Permission;
}