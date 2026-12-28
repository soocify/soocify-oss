import { Entity, Column, ManyToOne, JoinColumn, Index, Unique, OneToMany } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { PlatformType } from '../../../common/enums';
import { Organization } from '../../organizations/entities/organization.entity';
import { InboxEmailAccount } from './inbox-email-account.entity';
import { SocialAccount } from '../../social-accounts/entities/social-account.entity';
import { User } from '../../users/entities/user.entity';
import { InboxMessage } from './inbox-message.entity';

/** What kind of conversation a thread is. Platforms answer different subsets. */
export enum InboxChannel {
  /** A comment tree under one of your posts. */
  COMMENT = 'comment',
  /** A private conversation — Messenger, Instagram Direct. */
  DM = 'dm',
  /** A review left on your listing, e.g. Google Business. */
  REVIEW = 'review',
  /** An email conversation on a connected mailbox (IMAP/SMTP). */
  EMAIL = 'email',
}

export enum InboxThreadStatus {
  OPEN = 'open',
  /** Replied to, waiting on the other side. */
  PENDING = 'pending',
  CLOSED = 'closed',
}

/**
 * One conversation with one person on one connected account.
 *
 * A thread is keyed by `externalId` — the platform's own id for the conversation
 * (a post id for comments, a conversation id for DMs, a review id) — so the same
 * webhook or sync arriving twice updates the thread instead of duplicating it.
 */
@Entity('inbox_threads')
@Unique('uq_inbox_threads_account_external', ['socialAccountId', 'externalId'])
@Index('uq_inbox_threads_email_external', ['emailAccountId', 'externalId'], { unique: true, where: '"email_account_id" IS NOT NULL' })
@Index('idx_inbox_threads_organization', ['organizationId'])
@Index('idx_inbox_threads_last_message', ['organizationId', 'lastMessageAt'])
export class InboxThread extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  /** The social account the conversation is on; null for email conversations. */
  @Column({ type: 'uuid', name: 'social_account_id', nullable: true })
  socialAccountId: string | null;

  @ManyToOne(() => SocialAccount, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'social_account_id' })
  socialAccount: SocialAccount | null;

  /** The connected mailbox, for email conversations (platform `email`). */
  @Column({ type: 'uuid', name: 'email_account_id', nullable: true })
  emailAccountId: string | null;

  @ManyToOne(() => InboxEmailAccount, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'email_account_id' })
  emailAccount: InboxEmailAccount | null;

  // Shares the social_accounts enum type rather than declaring a second copy.
  @Column({ type: 'enum', enum: PlatformType, enumName: 'social_accounts_platform_enum' })
  platform: PlatformType;

  @Column({ type: 'enum', enum: InboxChannel, enumName: 'inbox_channel_enum' })
  channel: InboxChannel;

  /** The platform's id for this conversation. */
  @Column({ type: 'varchar', length: 255, name: 'external_id' })
  externalId: string;

  /** Who you are talking to, as the platform names them. */
  @Column({ type: 'varchar', length: 255, nullable: true, name: 'participant_external_id' })
  participantExternalId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true, name: 'participant_name' })
  participantName: string | null;

  @Column({ type: 'text', nullable: true, name: 'participant_avatar_url' })
  participantAvatarUrl: string | null;

  /** What the conversation is attached to: the post's caption, the review's title. */
  @Column({ type: 'text', nullable: true })
  subject: string | null;

  @Column({ type: 'text', nullable: true, name: 'permalink_url' })
  permalinkUrl: string | null;

  /** Stars, for review threads. Null everywhere else. */
  @Column({ type: 'int', nullable: true })
  rating: number | null;

  @Column({
    type: 'enum',
    enum: InboxThreadStatus,
    enumName: 'inbox_thread_status_enum',
    default: InboxThreadStatus.OPEN,
  })
  status: InboxThreadStatus;

  @Column({ type: 'int', default: 0, name: 'unread_count' })
  unreadCount: number;

  @Column({ type: 'text', nullable: true, name: 'last_message_preview' })
  lastMessagePreview: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_message_at' })
  lastMessageAt: Date | null;

  /** The team member who has taken this one on. */
  @Column({ type: 'uuid', nullable: true, name: 'assigned_to_user_id' })
  assignedToUserId: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'assigned_to_user_id' })
  assignedTo: User | null;

  @OneToMany(() => InboxMessage, (message) => message.thread)
  messages: InboxMessage[];

  @Column({ type: 'jsonb', nullable: true, default: {} })
  metadata: Record<string, any>;
}
