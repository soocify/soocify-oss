import { Entity, Column, OneToMany, Index, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { RolePermission } from './role-permission.entity';

// Database column names (snake_case)
type PermissionColumns = {
  readonly IS_ACTIVE: 'is_active';
};

const COLUMNS: PermissionColumns = {
  IS_ACTIVE: 'is_active',
};

@Entity('permissions')
@Unique(['resource', 'action'])
@Index('idx_permissions_resource', ['resource'])
export class Permission extends BaseEntity {
  @Column({ type: 'varchar', length: 100 })
  resource: string;

  @Column({ type: 'varchar', length: 50 })
  action: string;

  @Column({ type: 'varchar', length: 255 })
  name: string;

  @Column({ type: 'text', nullable: true })
  description: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  category: string;

  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_ACTIVE })
  isActive: boolean;

  /**
   * The kinds of organization this permission is offered to. Empty means every kind.
   *
   * A company has no Clients and no platform Admin; offering those in its role editor
   * would let an administrator tick access that nothing ever reads.
   */
  @Column({ type: 'jsonb', default: () => `'[]'`, name: 'applies_to_account_types' })
  appliesToAccountTypes: string[];

  @OneToMany(() => RolePermission, (rolePermission) => rolePermission.permission)
  rolePermissions: RolePermission[];
}