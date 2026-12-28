import { Entity, Column, Index, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

// Database column names (snake_case)
type AccountTypeColumns = {
  readonly IS_ACTIVE: 'is_active';
  readonly IS_SYSTEM: 'is_system';
  readonly IS_SELECTABLE_ON_SIGNUP: 'is_selectable_on_signup';
  readonly REQUIRES_APPROVAL: 'requires_approval';
  readonly ALLOWS_CLIENTS: 'allows_clients';
  readonly MANAGES_ORGANIZATION: 'manages_organization';
  readonly DEFAULT_PLAN_SLUG: 'default_plan_slug';
  readonly DEFAULT_MAX_CLIENTS: 'default_max_clients';
  readonly SORT_ORDER: 'sort_order';
};

const COLUMNS: AccountTypeColumns = {
  IS_ACTIVE: 'is_active',
  IS_SYSTEM: 'is_system',
  IS_SELECTABLE_ON_SIGNUP: 'is_selectable_on_signup',
  REQUIRES_APPROVAL: 'requires_approval',
  ALLOWS_CLIENTS: 'allows_clients',
  MANAGES_ORGANIZATION: 'manages_organization',
  DEFAULT_PLAN_SLUG: 'default_plan_slug',
  DEFAULT_MAX_CLIENTS: 'default_max_clients',
  SORT_ORDER: 'sort_order',
};

/**
 * An account type the platform offers, managed by the platform owner rather
 * than compiled in.
 *
 * `key` is what every other table stores (organizations.account_type,
 * subscription_plans.account_type), so it is immutable once created — the
 * label and the flags are the parts meant to be edited.
 */
@Entity('account_types')
@Unique(['key'])
@Index('idx_account_types_active', ['isActive'])
export class AccountTypeDefinition extends BaseEntity {
  @Column({ type: 'varchar', length: 50 })
  key: string;

  @Column({ type: 'varchar', length: 100 })
  label: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_ACTIVE })
  isActive: boolean;

  /** System types back product logic (agency clients, platform admin) and cannot be deleted. */
  @Column({ type: 'boolean', default: false, name: COLUMNS.IS_SYSTEM })
  isSystem: boolean;

  /** Whether this type is offered on the public signup form. */
  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_SELECTABLE_ON_SIGNUP })
  isSelectableOnSignup: boolean;

  /** Signups of this type land as pending and cannot publish until approved. */
  @Column({ type: 'boolean', default: false, name: COLUMNS.REQUIRES_APPROVAL })
  requiresApproval: boolean;

  /** Whether organizations of this type can manage sub-clients. */
  @Column({ type: 'boolean', default: false, name: COLUMNS.ALLOWS_CLIENTS })
  allowsClients: boolean;

  /**
   * Whether this type has a company profile to configure. False for a creator:
   * their workspace is themselves, so the Organization settings tab has nothing
   * to describe.
   */
  @Column({ type: 'boolean', default: true, name: COLUMNS.MANAGES_ORGANIZATION })
  managesOrganization: boolean;

  /** Plan a signup of this type falls back to when none was chosen. */
  @Column({ type: 'varchar', length: 100, nullable: true, name: COLUMNS.DEFAULT_PLAN_SLUG })
  defaultPlanSlug: string | null;

  @Column({ type: 'integer', default: 0, name: COLUMNS.DEFAULT_MAX_CLIENTS })
  defaultMaxClients: number;

  @Column({ type: 'integer', default: 0, name: COLUMNS.SORT_ORDER })
  sortOrder: number;
}
