import { Entity, Column, ManyToOne, JoinColumn, Index, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { InboxThread } from './inbox-thread.entity';
import { User } from '../../users/entities/user.entity';

export enum InboxMessageDirection {
  /** From the person on the platform, to you. */
  INBOUND = 'inbound',
  /** Sent from Soocify. */
  OUTBOUND = 'outbound',
}

export enum InboxMessageStatus {
  RECEIVED = 'received',
  SENDING = 'sending',
  SENT = 'sent',
  FAILED = 'failed',
}

/**
 * One comment, direct message or review body inside a thread.
 *
 * `externalId` is unique per thread so a replayed webhook and a scheduled sync
 * that see the same comment write one row between them.
 */
@Entity('inbox_messages')
@Unique('uq_inbox_messages_thread_external', ['threadId', 'externalId'])
@Index('idx_inbox_messages_thread', ['threadId', 'sentAt'])
export class InboxMessage extends BaseEntity {
  @Column({ type: 'uuid', name: 'thread_id' })
  threadId: string;

  @ManyToOne(() => InboxThread, (thread) => thread.messages, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'thread_id' })
  thread: InboxThread;

  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  /** The platform's id for this message. Null only while an outbound send is in flight. */
  @Column({ type: 'varchar', length: 255, nullable: true, name: 'external_id' })
  externalId: string | null;

  @Column({ type: 'enum', enum: InboxMessageDirection, enumName: 'inbox_message_direction_enum' })
  direction: InboxMessageDirection;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'author_external_id' })
  authorExternalId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'author_name' })
  authorName: string | null;

  @Column({ type: 'text', nullable: true })
  text: string | null;

  /** Images, video or audio attached to the message, as URLs. */
  @Column({ type: 'jsonb', nullable: true, default: [], name: 'media_urls' })
  mediaUrls: string[];

  /** The comment this one answers, for platforms with nested comment trees. */
  @Column({ type: 'varchar', length: 255, nullable: true, name: 'parent_external_id' })
  parentExternalId: string | null;

  @Column({
    type: 'enum',
    enum: InboxMessageStatus,
    enumName: 'inbox_message_status_enum',
    default: InboxMessageStatus.RECEIVED,
  })
  status: InboxMessageStatus;

  @Column({ type: 'text', nullable: true, name: 'error_message' })
  errorMessage: string | null;

  /** Who in your team sent it, for outbound messages. */
  @Column({ type: 'uuid', nullable: true, name: 'sent_by_user_id' })
  sentByUserId: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'sent_by_user_id' })
  sentBy: User | null;

  @Column({ type: 'timestamptz', name: 'sent_at' })
  sentAt: Date;

  @Column({ type: 'jsonb', nullable: true, default: {} })
  metadata: Record<string, any>;
}
