import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * Somewhere to send events as they happen — a Zapier catch hook, an internal
 * service, anything that speaks HTTP.
 *
 * Each delivery is signed with the endpoint's own secret, so the receiver can
 * tell a real event from anyone who guessed the URL.
 */
@Entity('webhook_endpoints')
@Index('idx_webhook_endpoints_organization', ['organizationId'])
export class WebhookEndpoint extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  @Column({ type: 'text' })
  url: string;

  @Column({ type: 'varchar', length: 120, nullable: true })
  description: string | null;

  /** Event names this endpoint wants; `*` means everything. */
  @Column({ type: 'text', array: true, default: () => "'{}'" })
  events: string[];

  /** Signing secret, shown once and thereafter only used to sign. */
  @Column({ type: 'varchar', length: 64 })
  secret: string;

  @Column({ type: 'boolean', default: true, name: 'is_active' })
  isActive: boolean;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_delivery_at' })
  lastDeliveryAt: Date | null;

  /** Empty when the last delivery succeeded. */
  @Column({ type: 'text', nullable: true, name: 'last_error' })
  lastError: string | null;

  /**
   * Consecutive failures. An endpoint that has been dead for a long time is
   * disabled rather than retried forever.
   */
  @Column({ type: 'int', default: 0, name: 'failure_count' })
  failureCount: number;

  @Column({ type: 'int', default: 0, name: 'delivery_count' })
  deliveryCount: number;
}
