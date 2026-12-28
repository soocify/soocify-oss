import { Entity, Column, OneToMany, ManyToOne, JoinColumn, Index, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { AccountType, OrganizationApprovalStatus } from '../../../common/enums';
import { OrganizationSettings } from '../organization-settings';

// Database column names (snake_case)
type OrganizationColumns = {
  readonly ACCOUNT_TYPE: 'account_type';
  readonly PARENT_ORG_ID: 'parent_org_id';
  readonly LOGO_URL: 'logo_url';
  readonly COMPANY_NAME: 'company_name';
  readonly COMPANY_SIZE: 'company_size';
  readonly CONTACT_EMAIL: 'contact_email';
  readonly CONTACT_PHONE: 'contact_phone';
  readonly VAT_NUMBER: 'vat_number';
  readonly PAN_NUMBER: 'pan_number';
  readonly BILLING_ADDRESS: 'billing_address';
  readonly COUNTRY: 'country';
  readonly IS_ACTIVE: 'is_active';
  readonly MAX_CLIENTS: 'max_clients';
  readonly TRIAL_START_DATE: 'trial_start_date';
  readonly TRIAL_END_DATE: 'trial_end_date';
  readonly IS_ON_TRIAL: 'is_on_trial';
  readonly SUBSCRIPTION_STATUS: 'subscription_status';
  readonly SELECTED_PLAN: 'selected_plan';
  readonly PLAN_TYPE: 'plan_type';
  readonly PLAN_PRICE: 'plan_price';
  readonly BILLING_CYCLE: 'billing_cycle';
  readonly STRIPE_CUSTOMER_ID: 'stripe_customer_id';
  readonly STRIPE_SUBSCRIPTION_ID: 'stripe_subscription_id';
  readonly SUBSCRIPTION_START_DATE: 'subscription_start_date';
  readonly SUBSCRIPTION_END_DATE: 'subscription_end_date';
  readonly CREDIT_BALANCE: 'credit_balance';
  readonly TOTAL_CREDITS_EARNED: 'total_credits_earned';
  readonly TOTAL_CREDITS_USED: 'total_credits_used';
  readonly CREDITS_EXHAUSTED: 'credits_exhausted';
  readonly CREDITS_EXHAUSTED_AT: 'credits_exhausted_at';
  readonly APPROVAL_STATUS: 'approval_status';
  readonly APPROVED_AT: 'approved_at';
  readonly APPROVED_BY_ID: 'approved_by_id';
  readonly REJECTION_REASON: 'rejection_reason';
  readonly PRIVACY_POLICY_ACCEPTED_AT: 'privacy_policy_accepted_at';
  readonly PRIVACY_POLICY_VERSION: 'privacy_policy_version';
};

const COLUMNS: OrganizationColumns = {
  ACCOUNT_TYPE: 'account_type',
  PARENT_ORG_ID: 'parent_org_id',
  LOGO_URL: 'logo_url',
  COMPANY_NAME: 'company_name',
  COMPANY_SIZE: 'company_size',
  CONTACT_EMAIL: 'contact_email',
  CONTACT_PHONE: 'contact_phone',
  VAT_NUMBER: 'vat_number',
  PAN_NUMBER: 'pan_number',
  BILLING_ADDRESS: 'billing_address',
  COUNTRY: 'country',
  IS_ACTIVE: 'is_active',
  MAX_CLIENTS: 'max_clients',
  TRIAL_START_DATE: 'trial_start_date',
  TRIAL_END_DATE: 'trial_end_date',
  IS_ON_TRIAL: 'is_on_trial',
  SUBSCRIPTION_STATUS: 'subscription_status',
  SELECTED_PLAN: 'selected_plan',
  PLAN_TYPE: 'plan_type',
  PLAN_PRICE: 'plan_price',
  BILLING_CYCLE: 'billing_cycle',
  STRIPE_CUSTOMER_ID: 'stripe_customer_id',
  STRIPE_SUBSCRIPTION_ID: 'stripe_subscription_id',
  SUBSCRIPTION_START_DATE: 'subscription_start_date',
  SUBSCRIPTION_END_DATE: 'subscription_end_date',
  CREDIT_BALANCE: 'credit_balance',
  TOTAL_CREDITS_EARNED: 'total_credits_earned',
  TOTAL_CREDITS_USED: 'total_credits_used',
  CREDITS_EXHAUSTED: 'credits_exhausted',
  CREDITS_EXHAUSTED_AT: 'credits_exhausted_at',
  APPROVAL_STATUS: 'approval_status',
  APPROVED_AT: 'approved_at',
  APPROVED_BY_ID: 'approved_by_id',
  REJECTION_REASON: 'rejection_reason',
  PRIVACY_POLICY_ACCEPTED_AT: 'privacy_policy_accepted_at',
  PRIVACY_POLICY_VERSION: 'privacy_policy_version',
};

@Entity('organizations')
@Unique(['slug'])
@Index('idx_organizations_parent', ['parentOrgId'])
@Index('idx_organizations_slug', ['slug'])
export class Organization extends BaseEntity {
  @Column({ type: 'varchar', length: 255 })
  name: string;

  @Column({ type: 'varchar', length: 255, unique: true })
  slug: string;

  /**
   * Key of a row in `account_types`. Stored as text, not a database enum, so
   * the platform owner can add or retire types without a migration.
   * `AccountType` lists the keys the product itself reasons about.
   */
  @Column({
    type: 'varchar',
    length: 50,
    default: AccountType.COMPANY,
    name: COLUMNS.ACCOUNT_TYPE,
  })
  accountType: string;

  @Column({ type: 'uuid', nullable: true, name: COLUMNS.PARENT_ORG_ID })
  parentOrgId: string;

  @ManyToOne(() => Organization, (org) => org.childOrganizations, { nullable: true })
  @JoinColumn({ name: COLUMNS.PARENT_ORG_ID })
  parentOrganization: Organization;

  @OneToMany(() => Organization, (org) => org.parentOrganization)
  childOrganizations: Organization[];

  @Column({ type: 'text', nullable: true, name: COLUMNS.LOGO_URL })
  logoUrl: string;

  @Column({ type: 'text', nullable: true })
  description: string;

  @Column({ type: 'varchar', length: 10, nullable: true, default: 'en' })
  language: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  website: string;

  @Column({ type: 'varchar', length: 255, nullable: true, name: COLUMNS.COMPANY_NAME })
  companyName: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  industry: string;

  @Column({ type: 'varchar', length: 50, nullable: true, name: COLUMNS.COMPANY_SIZE })
  companySize: string;

  @Column({ type: 'varchar', length: 255, nullable: true, name: COLUMNS.CONTACT_EMAIL })
  contactEmail: string;

  @Column({ type: 'varchar', length: 50, nullable: true, name: COLUMNS.CONTACT_PHONE })
  contactPhone: string;

  @Column({ type: 'varchar', length: 100, nullable: true, name: COLUMNS.VAT_NUMBER })
  vatNumber: string;

  @Column({ type: 'varchar', length: 100, nullable: true, name: COLUMNS.PAN_NUMBER })
  panNumber: string;

  @Column({ type: 'text', nullable: true, name: COLUMNS.BILLING_ADDRESS })
  billingAddress: string;

  @Column({ type: 'varchar', length: 2, nullable: true, name: COLUMNS.COUNTRY })
  country: string; // ISO 3166-1 alpha-2 (e.g., 'NP'). Drives manual vs Stripe billing.

  @Column({ type: 'varchar', length: 50, default: 'UTC' })
  timezone: string;

  /**
   * Whether this organization refreshes its channels on a schedule.
   *
   * Off by default: turning it on for every existing organization would start
   * spending platform API calls on a schedule nobody asked for.
   */
  @Column({ type: 'boolean', default: false, name: 'auto_sync_enabled' })
  autoSyncEnabled: boolean;

  /**
   * Local times of day to refresh at, as "HH:MM", read in `timezone`.
   *
   * A list rather than one time because how often a customer may refresh is the
   * difference between plans; the plan's `maxDailySyncs` caps how many entries
   * this may hold.
   */
  @Column({ type: 'jsonb', default: [], name: 'auto_sync_times' })
  autoSyncTimes: string[];

  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_ACTIVE })
  isActive: boolean;

  /**
   * Goes up by one whenever anything that decides what this organization's members may do changes.
   * Returned on /auth/me so a client that missed the realtime push (tab closed)
   * can tell its cached permissions are out of date.
   */
  @Column({ type: 'integer', default: 0, name: 'permissions_version' })
  permissionsRevision: number;

  @Column({ type: 'integer', nullable: true, name: COLUMNS.MAX_CLIENTS })
  maxClients: number;

  @Column({ type: 'timestamp with time zone', nullable: true, name: COLUMNS.TRIAL_START_DATE })
  trialStartDate: Date;

  @Column({ type: 'timestamp with time zone', nullable: true, name: COLUMNS.TRIAL_END_DATE })
  trialEndDate: Date;

  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_ON_TRIAL })
  isOnTrial: boolean;

  @Column({ type: 'varchar', length: 50, nullable: true, name: COLUMNS.SUBSCRIPTION_STATUS })
  subscriptionStatus: string; // 'trial', 'active', 'expired', 'cancelled'

  @Column({ type: 'varchar', length: 100, nullable: true, name: COLUMNS.SELECTED_PLAN })
  selectedPlan: string; // e.g., 'starter', 'professional', 'enterprise'

  @Column({ type: 'varchar', length: 50, nullable: true, name: COLUMNS.PLAN_TYPE })
  planType: string; // 'company' or 'agency'

  @Column({ type: 'decimal', precision: 10, scale: 2, nullable: true, name: COLUMNS.PLAN_PRICE })
  planPrice: number; // Monthly price of the selected plan

  @Column({ type: 'varchar', length: 20, nullable: true, name: COLUMNS.BILLING_CYCLE })
  billingCycle: string; // 'monthly' or 'yearly'

  @Column({ type: 'varchar', length: 255, nullable: true, name: COLUMNS.STRIPE_CUSTOMER_ID })
  stripeCustomerId: string;

  @Column({ type: 'varchar', length: 255, nullable: true, name: COLUMNS.STRIPE_SUBSCRIPTION_ID })
  stripeSubscriptionId: string;

  @Column({ type: 'timestamp with time zone', nullable: true, name: COLUMNS.SUBSCRIPTION_START_DATE })
  subscriptionStartDate: Date;

  @Column({ type: 'timestamp with time zone', nullable: true, name: COLUMNS.SUBSCRIPTION_END_DATE })
  subscriptionEndDate: Date;

  /**
   * This organization's own referral code.
   *
   * Generated the first time the referral page is opened rather than at signup, so
   * every existing organization gets one without a backfill.
   */
  @Column({ type: 'varchar', length: 32, nullable: true, unique: true, name: 'referral_code' })
  referralCode: string | null;

  // Credit System
  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0, name: COLUMNS.CREDIT_BALANCE })
  creditBalance: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0, name: COLUMNS.TOTAL_CREDITS_EARNED })
  totalCreditsEarned: number;

  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0, name: COLUMNS.TOTAL_CREDITS_USED })
  totalCreditsUsed: number;

  @Column({ type: 'boolean', default: false, name: COLUMNS.CREDITS_EXHAUSTED })
  creditsExhausted: boolean;

  @Column({ type: 'timestamp with time zone', nullable: true, name: COLUMNS.CREDITS_EXHAUSTED_AT })
  creditsExhaustedAt: Date | null;

  @Column({ type: 'jsonb', default: {} })
  settings: OrganizationSettings;

  /**
   * Platform review state. Creator signups are free and self-serve, so they
   * land as PENDING and cannot publish to any social account until a platform
   * admin approves them. Every other account type is created APPROVED.
   */
  @Column({
    type: 'enum',
    enum: OrganizationApprovalStatus,
    default: OrganizationApprovalStatus.APPROVED,
    name: COLUMNS.APPROVAL_STATUS,
  })
  approvalStatus: OrganizationApprovalStatus;

  @Column({ type: 'timestamp with time zone', nullable: true, name: COLUMNS.APPROVED_AT })
  approvedAt: Date | null;

  @Column({ type: 'uuid', nullable: true, name: COLUMNS.APPROVED_BY_ID })
  approvedById: string | null;

  @Column({ type: 'text', nullable: true, name: COLUMNS.REJECTION_REASON })
  rejectionReason: string | null;

  /** When the signup accepted the privacy policy, and which version they saw. */
  @Column({ type: 'timestamp with time zone', nullable: true, name: COLUMNS.PRIVACY_POLICY_ACCEPTED_AT })
  privacyPolicyAcceptedAt: Date | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: COLUMNS.PRIVACY_POLICY_VERSION })
  privacyPolicyVersion: string | null;
}