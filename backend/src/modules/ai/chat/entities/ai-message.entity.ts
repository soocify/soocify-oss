import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../../common/entities/base.entity';

export type AiMessageRole = 'user' | 'assistant' | 'tool';

/**
 * One turn. Tool results are stored as their own messages so a conversation can
 * be replayed to the model exactly as it happened — a transcript that omits
 * what a tool returned invents a different conversation on every reload.
 */
@Entity('ai_messages')
@Index('idx_ai_messages_conversation', ['conversationId', 'createdAt'])
export class AiMessage extends BaseEntity {
  @Column({ type: 'uuid', name: 'conversation_id' })
  conversationId: string;

  @Column({ type: 'varchar', length: 16 })
  role: AiMessageRole;

  @Column({ type: 'text', nullable: true })
  content: string | null;

  /** What the assistant asked to do, before anybody agreed to it. */
  @Column({ type: 'jsonb', nullable: true, name: 'tool_calls' })
  toolCalls: any[] | null;

  /** Ties a tool result back to the call that asked for it. */
  @Column({ type: 'varchar', length: 80, nullable: true, name: 'tool_call_id' })
  toolCallId: string | null;
}
