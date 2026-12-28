import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../../common/entities/base.entity';

/** One ongoing conversation between a person and the assistant. */
@Entity('ai_conversations')
@Index('idx_ai_conversations_org_user', ['organizationId', 'userId'])
export class AiConversation extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @Column({ type: 'uuid', nullable: true, name: 'user_id' })
  userId: string | null;

  /** Taken from the opening message, so a list of these reads as a list of topics. */
  @Column({ type: 'varchar', length: 200, nullable: true })
  title: string | null;
}
