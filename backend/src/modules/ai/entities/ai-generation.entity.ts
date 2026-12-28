import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * What a generation produced.
 *
 * `enhance` is not a fourth kind of content but a different relationship to it:
 * the input is the user's own asset and the output is that asset improved. It is
 * a modality here because it is billed, queued and recorded exactly like the
 * others, and splitting it out would mean duplicating all three.
 */
export type AiModality = 'text' | 'image' | 'video' | 'enhance';
export type AiGenerationStatus = 'queued' | 'running' | 'succeeded' | 'failed';

/** Reached a conclusion, one way or the other. */
export const TERMINAL_STATUSES: AiGenerationStatus[] = ['succeeded', 'failed'];

/**
 * One generation, kept whether it worked or not.
 *
 * Stored for three reasons that each matter on their own: a good result has to
 * be reproducible, so the prompt, parameters and model version are all kept; a
 * customer asking why they were charged needs an answer; and a failed
 * generation that charged nothing still has to be visible, or "it did nothing
 * and took my credits" cannot be disproved.
 */
@Entity('ai_generations')
@Index('idx_ai_generations_org_created', ['organizationId', 'createdAt'])
export class AiGeneration extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  @Column({ type: 'uuid', nullable: true, name: 'user_id' })
  userId: string | null;

  @Column({ type: 'varchar', length: 10 })
  modality: AiModality;

  @Column({ type: 'varchar', length: 16 })
  status: AiGenerationStatus;

  /** What the person asked for, before anything was added to it. */
  @Column({ type: 'text' })
  prompt: string;

  /** What was actually sent, brand profile and signals included. */
  @Column({ type: 'text', nullable: true, name: 'resolved_prompt' })
  resolvedPrompt: string | null;

  @Column({ type: 'jsonb', default: {} })
  params: Record<string, any>;

  @Column({ type: 'varchar', length: 60, nullable: true })
  provider: string | null;

  /** Pinned, so a result can be reproduced against the same model version. */
  @Column({ type: 'varchar', length: 120, nullable: true })
  model: string | null;

  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, name: 'credits_spent' })
  creditsSpent: number;

  /**
   * Tokens as the provider counted them, not as we estimated them.
   *
   * Credits are what the customer is charged; tokens are what we were charged.
   * Keeping both is the only way to see whether the credit price for a modality
   * is actually covering its cost, and the only way to answer a customer who
   * asks why one generation cost more than another. Null where a provider does
   * not report usage, which is common for image endpoints.
   */
  @Column({ type: 'int', nullable: true, name: 'prompt_tokens' })
  promptTokens: number | null;

  @Column({ type: 'int', nullable: true, name: 'completion_tokens' })
  completionTokens: number | null;

  @Column({ type: 'int', nullable: true, name: 'total_tokens' })
  totalTokens: number | null;

  /** Generated text variants, or URLs for media. */
  @Column({ type: 'jsonb', default: [] })
  outputs: any[];

  @Column({ type: 'text', nullable: true, name: 'error_message' })
  errorMessage: string | null;

  @Column({ type: 'uuid', nullable: true, name: 'category_id' })
  categoryId: string | null;

  /** The template that shaped this, so a result traces back to its recipe. */
  @Column({ type: 'uuid', nullable: true, name: 'template_id' })
  templateId: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  platform: string | null;

  @Column({ type: 'int', nullable: true, name: 'duration_ms' })
  durationMs: number | null;

  /**
   * What this cost us, as opposed to what it was billed at.
   *
   * Stored rather than derived, because provider prices change and a cost
   * recomputed later against later rates is not what was actually paid.
   */
  @Column({ type: 'numeric', precision: 12, scale: 6, nullable: true, name: 'cost_usd' })
  costUsd: number | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'started_at' })
  startedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'finished_at' })
  finishedAt: Date | null;

  /** Guards against a poisonous job being retried for ever. */
  @Column({ type: 'int', default: 0 })
  attempts: number;

  /** The provider's own job handle, for the asynchronous APIs that return one. */
  @Column({ type: 'varchar', length: 120, nullable: true, name: 'provider_job_id' })
  providerJobId: string | null;
}
