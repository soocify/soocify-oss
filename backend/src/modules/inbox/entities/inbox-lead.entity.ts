import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';
import { InboxThread } from './inbox-thread.entity';

/** The built-in stages. A workspace can rename, add and remove stages (settings.inboxLeads.stages). */
export enum InboxLeadStatus {
  NEW = 'new',
  CONTACTED = 'contacted',
  QUALIFIED = 'qualified',
  WON = 'won',
  LOST = 'lost',
}

export const LEAD_STATUSES = Object.values(InboxLeadStatus);

/** How the lead got here. */
export enum InboxLeadSource {
  /** Someone saved the conversation as a lead, or typed one in. */
  MANUAL = 'manual',
  /** The customer sent an email address or phone number in a message. */
  AUTO = 'auto',
}

/**
 * A potential customer found in the inbox.
 *
 * Usually tied to the conversation it came from (one lead per conversation), so the
 * team can jump back to the chat; a lead can also be typed in by hand with no thread.
 * Deleting the conversation keeps the lead and just drops the link.
 */
@Entity('inbox_leads')
@Index('idx_inbox_leads_org_status', ['organizationId', 'status'])
@Index('idx_inbox_leads_org_created', ['organizationId', 'createdAt'])
@Index('uq_inbox_leads_thread', ['threadId'], { unique: true, where: '"thread_id" IS NOT NULL' })
export class InboxLead extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: Organization;

  @Column({ type: 'uuid', name: 'thread_id', nullable: true })
  threadId: string | null;

  @ManyToOne(() => InboxThread, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'thread_id' })
  thread: InboxThread | null;

  @Column({ type: 'varchar', length: 200 })
  name: string;

  @Column({ type: 'varchar', length: 320, nullable: true })
  email: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  phone: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  company: string | null;

  @Column({ type: 'varchar', length: 200, name: 'job_title', nullable: true })
  jobTitle: string | null;

  /** linkedin.com/in/… profile. Stored as a link only; never fetched. */
  @Column({ type: 'varchar', length: 500, name: 'linkedin_url', nullable: true })
  linkedinUrl: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  website: string | null;

  /** Platform and channel of the conversation it came from (null for hand-typed leads). */
  @Column({ type: 'varchar', length: 40, nullable: true })
  platform: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  channel: string | null;

  @Column({ type: 'varchar', length: 1000, name: 'avatar_url', nullable: true })
  avatarUrl: string | null;

  /** The key of a stage in the workspace's pipeline. */
  @Column({ type: 'varchar', length: 20, default: InboxLeadStatus.NEW })
  status: string;

  @Column({ type: 'varchar', length: 10, default: InboxLeadSource.MANUAL })
  source: InboxLeadSource;

  /** Expected deal size, in `currency`. */
  @Column({ type: 'numeric', precision: 12, scale: 2, nullable: true })
  value: string | null;

  @Column({ type: 'varchar', length: 3, nullable: true })
  currency: string | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  tags: string[];

  @Column({ type: 'uuid', name: 'assigned_to_user_id', nullable: true })
  assignedToUserId: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'assigned_to_user_id' })
  assignedTo: User | null;

  @Column({ type: 'uuid', name: 'created_by_user_id', nullable: true })
  createdByUserId: string | null;

  /** Last time the customer wrote, or the team changed the status. */
  @Column({ type: 'timestamp with time zone', name: 'last_contact_at', nullable: true })
  lastContactAt: Date | null;
}
