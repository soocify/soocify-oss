import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export type AdActorType = 'user' | 'api_key';
export type AdActionOutcome = 'ok' | 'blocked' | 'failed';

/**
 * One thing done to an ad through Soocify: who did it, to what, for how much,
 * and whether it went through. The record a workspace reads when it asks
 * "who started spending this?" — especially when the answer is an assistant.
 */
@Entity('ad_actions')
@Index('idx_ad_actions_org_created', ['organizationId', 'createdAt'])
export class AdAction extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  /** meta, google, tiktok… */
  @Column({ type: 'varchar', length: 20 })
  platform: string;

  /** create_campaign, launch, pause, update_budget, boost… */
  @Column({ type: 'varchar', length: 40 })
  action: string;

  @Column({ type: 'varchar', length: 64, name: 'ad_account_id', nullable: true })
  adAccountId: string | null;

  @Column({ type: 'varchar', length: 64, name: 'object_id', nullable: true })
  objectId: string | null;

  /** The daily budget involved, in the ad account's currency. */
  @Column({
    type: 'numeric', precision: 14, scale: 2, nullable: true,
    transformer: { to: (v: number | null) => v, from: (v: string | null) => (v == null ? null : Number(v)) },
  })
  amount: number | null;

  @Column({ type: 'varchar', length: 3, nullable: true })
  currency: string | null;

  @Column({ type: 'varchar', length: 10, name: 'actor_type' })
  actorType: AdActorType;

  @Column({ type: 'uuid', name: 'actor_id', nullable: true })
  actorId: string | null;

  /** A person's name or an API key's name, e.g. "Claude (connected 2026-12-21)". */
  @Column({ type: 'varchar', length: 160, name: 'actor_label', nullable: true })
  actorLabel: string | null;

  @Column({ type: 'varchar', length: 10 })
  outcome: AdActionOutcome;

  @Column({ type: 'text', nullable: true })
  message: string | null;

  @Column({ type: 'jsonb', nullable: true })
  detail: Record<string, any> | null;
}
