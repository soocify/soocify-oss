import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { AccountType, UserRole } from '../../../common/enums';

// Database column names (snake_case)
type SidebarItemColumns = {
  readonly PARENT_ID: 'parent_id';
  readonly ICON_NAME: 'icon_name';
  readonly SORT_ORDER: 'sort_order';
  readonly IS_VISIBLE: 'is_visible';
  readonly IS_DIVIDER: 'is_divider';
  readonly SECTION_LABEL: 'section_label';
  readonly ALLOWED_ACCOUNT_TYPES: 'allowed_account_types';
  readonly ALLOWED_ROLES: 'allowed_roles';
  readonly REQUIRED_PERMISSION: 'required_permission';
};

const COLUMNS: SidebarItemColumns = {
  PARENT_ID: 'parent_id',
  ICON_NAME: 'icon_name',
  SORT_ORDER: 'sort_order',
  IS_VISIBLE: 'is_visible',
  IS_DIVIDER: 'is_divider',
  SECTION_LABEL: 'section_label',
  ALLOWED_ACCOUNT_TYPES: 'allowed_account_types',
  ALLOWED_ROLES: 'allowed_roles',
  REQUIRED_PERMISSION: 'required_permission',
};

@Entity('sidebar_items')
@Index('idx_sidebar_parent', ['parentId'])
@Index('idx_sidebar_sort', ['sortOrder'])
export class SidebarItem extends BaseEntity {
  @Column({ type: 'varchar', length: 255 })
  label: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  path: string;

  @Column({ type: 'varchar', length: 100, nullable: true, name: COLUMNS.ICON_NAME })
  iconName: string;

  @Column({ type: 'uuid', nullable: true, name: COLUMNS.PARENT_ID })
  parentId: string;

  @Column({ type: 'integer', default: 0, name: COLUMNS.SORT_ORDER })
  sortOrder: number;

  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_VISIBLE })
  isVisible: boolean;

  @Column({ type: 'boolean', default: false, name: COLUMNS.IS_DIVIDER })
  isDivider: boolean;

  @Column({ type: 'varchar', length: 100, nullable: true, name: COLUMNS.SECTION_LABEL })
  sectionLabel: string;

  // JSON array of allowed account types
  @Column({ type: 'jsonb', default: [], name: COLUMNS.ALLOWED_ACCOUNT_TYPES })
  allowedAccountTypes: AccountType[];

  // JSON array of allowed roles
  @Column({ type: 'jsonb', default: [], name: COLUMNS.ALLOWED_ROLES })
  allowedRoles: UserRole[];

  // Required permission in format "resource:action"
  @Column({ type: 'varchar', length: 255, nullable: true, name: COLUMNS.REQUIRED_PERMISSION })
  requiredPermission: string;

  @Column({ type: 'text', nullable: true })
  description: string;
}
