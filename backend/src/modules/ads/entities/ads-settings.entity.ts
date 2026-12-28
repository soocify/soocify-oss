import { Column, Entity, JoinColumn, OneToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';

/** numeric columns arrive as strings; read them as numbers, keep null as null. */
const money = {
  to: (value: number | null) => value,
  from: (value: string | null) => (value === null || value === undefined ? null : Number(value)),
};

/**
 * A workspace's ad spending rules.
 *
 * Every launch, resume and budget increase made through Soocify — by a person,
 * the API or an AI assistant — is checked against these before anything is
 * allowed to spend. Limits are in one currency; an ad account in another
 * currency is refused rather than converted at a guessed rate.
 */
@Entity('ads_settings')
export class AdsSettings extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id', unique: true })
  organizationId: string;

  @OneToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  /** ISO currency the limits are in, e.g. USD, NPR. */
  @Column({ type: 'varchar', length: 3, nullable: true })
  currency: string | null;

  /** Most that all running campaigns together may be set to spend per day. Null: no limit. */
  @Column({ type: 'numeric', precision: 14, scale: 2, nullable: true, name: 'daily_limit', transformer: money })
  dailyLimit: number | null;

  /** Most that may be spent in a calendar month, counting what is already spent. Null: no limit. */
  @Column({ type: 'numeric', precision: 14, scale: 2, nullable: true, name: 'monthly_limit', transformer: money })
  monthlyLimit: number | null;

  /** Largest daily budget any single campaign may have. Null: no limit. */
  @Column({ type: 'numeric', precision: 14, scale: 2, nullable: true, name: 'max_campaign_daily_budget', transformer: money })
  maxCampaignDailyBudget: number | null;

  /**
   * Whether AI assistants and API keys may start spending on their own. They can
   * always build campaigns paused. Even when allowed, they need a daily limit set.
   */
  @Column({ type: 'boolean', default: true, name: 'ai_may_launch' })
  aiMayLaunch: boolean;
}
