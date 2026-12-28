import { Column, Entity } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export type NotificationTemplateType = 'email' | 'push' | 'in_app';

/**
 * One of the messages this system sends.
 *
 * The content stays in the pug files — `templateKey` points at one. This row is
 * the switch that turns a message on or off and the record of how often it goes
 * out, so an administrator can see what the product emails without reading code.
 */
@Entity('notification_templates')
export class NotificationTemplate extends BaseEntity {
  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'varchar', length: 20, default: 'email' })
  type: NotificationTemplateType;

  @Column({ type: 'varchar', length: 500, nullable: true })
  subject: string | null;

  @Column({ type: 'text', nullable: true })
  body: string | null;

  @Column({ type: 'varchar', length: 120, name: 'template_key', nullable: true })
  templateKey: string | null;

  @Column({ type: 'boolean', name: 'is_active', default: true })
  isActive: boolean;

  @Column({ type: 'int', name: 'sent_count', default: 0 })
  sentCount: number;

  @Column({ type: 'timestamptz', name: 'last_sent_at', nullable: true })
  lastSentAt: Date | null;
}
