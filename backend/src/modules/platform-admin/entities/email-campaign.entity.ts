import { Column, Entity } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export type EmailCampaignStatus = 'draft' | 'scheduled' | 'sent' | 'failed';

/** A marketing email, and how it did. */
@Entity('email_campaigns')
export class EmailCampaign extends BaseEntity {
  @Column({ type: 'varchar', length: 255 })
  name: string;

  @Column({ type: 'varchar', length: 500 })
  subject: string;

  @Column({ type: 'text', nullable: true })
  body: string | null;

  @Column({ type: 'varchar', length: 20, default: 'draft' })
  status: EmailCampaignStatus;

  /**
   * Counted at send time rather than derived from the audience query: who that
   * query matched a month ago is not who it matches today, and a rate computed
   * against today's audience would drift every time the page is opened.
   */
  @Column({ type: 'int', name: 'recipient_count', default: 0 })
  recipientCount: number;

  @Column({ type: 'int', name: 'sent_count', default: 0 })
  sentCount: number;

  @Column({ type: 'int', name: 'opened_count', default: 0 })
  openedCount: number;

  @Column({ type: 'int', name: 'clicked_count', default: 0 })
  clickedCount: number;

  @Column({ type: 'timestamptz', name: 'scheduled_for', nullable: true })
  scheduledFor: Date | null;

  @Column({ type: 'timestamptz', name: 'sent_at', nullable: true })
  sentAt: Date | null;

  @Column({ type: 'uuid', name: 'created_by_user_id', nullable: true })
  createdByUserId: string | null;
}
