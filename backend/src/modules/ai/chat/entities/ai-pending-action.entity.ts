import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../../common/entities/base.entity';

export type PendingActionStatus = 'pending' | 'confirmed' | 'rejected' | 'failed';

/**
 * Something the assistant wants to do, waiting on a person to agree.
 *
 * The whole point of the feature is that a sentence can create a category or
 * put a post in the calendar. That is also the whole risk, so nothing that
 * changes anything runs from the model's say-so alone: the call is written
 * down, shown, and executed only when somebody confirms this exact row.
 */
@Entity('ai_pending_actions')
@Index('idx_ai_pending_actions_conversation', ['conversationId'])
export class AiPendingAction extends BaseEntity {
  @Column({ type: 'uuid', name: 'conversation_id' })
  conversationId: string;

  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @Column({ type: 'uuid', nullable: true, name: 'user_id' })
  userId: string | null;

  @Column({ type: 'varchar', length: 60 })
  tool: string;

  /** The call that raised it, so the outcome can be written back to that line. */
  @Column({ type: 'varchar', length: 80, nullable: true, name: 'tool_call_id' })
  toolCallId: string | null;

  /** Exactly the arguments that will be used, not a paraphrase of them. */
  @Column({ type: 'jsonb' })
  args: Record<string, any>;

  /** Plain-English description shown before anyone agrees. */
  @Column({ type: 'text' })
  summary: string;

  @Column({ type: 'varchar', length: 16, default: 'pending' })
  status: PendingActionStatus;

  @Column({ type: 'jsonb', nullable: true })
  result: Record<string, any> | null;

  @Column({ type: 'text', nullable: true, name: 'error_message' })
  errorMessage: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'decided_at' })
  decidedAt: Date | null;
}
