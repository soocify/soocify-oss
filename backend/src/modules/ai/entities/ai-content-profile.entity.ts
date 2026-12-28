import { Entity, Column } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * What an organization wants its generated content to sound like.
 *
 * Set once and applied to every generation, which is the difference between
 * output that reads like the brand and output that reads like a language model.
 * Everything here is optional: a profile nobody has filled in still produces
 * content, it just has less to go on.
 */
@Entity('ai_content_profiles')
export class AiContentProfile extends BaseEntity {
  @Column({ type: 'uuid', name: 'organization_id' })
  organizationId: string;

  /** Null for an organization's own profile; set when an agency configures a client's brand. */
  @Column({ type: 'uuid', nullable: true, name: 'client_id' })
  clientId: string | null;

  /** "Warm and plain-spoken. Short sentences. Never salesy." */
  @Column({ type: 'text', nullable: true, name: 'brand_voice' })
  brandVoice: string | null;

  /** Who is being written for. */
  @Column({ type: 'text', nullable: true })
  audience: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  industry: string | null;

  /** Used as context, and as the thing a reader is sent to. */
  @Column({ type: 'text', nullable: true, name: 'website_url' })
  websiteUrl: string | null;

  /** ISO codes. Empty means write in the language of the prompt. */
  @Column({ type: 'jsonb', default: [] })
  languages: string[];

  /** Claims and words this brand must never make or use. */
  @Column({ type: 'jsonb', default: [], name: 'banned_words' })
  bannedWords: string[];

  /** none | sparing | liberal */
  @Column({ type: 'varchar', length: 20, default: 'sparing', name: 'emoji_policy' })
  emojiPolicy: string;

  @Column({ type: 'varchar', length: 200, nullable: true, name: 'default_cta' })
  defaultCta: string | null;

  /** Anything the fields above do not cover. */
  @Column({ type: 'text', nullable: true, name: 'extra_context' })
  extraContext: string | null;

  /**
   * Tool names the assistant may run without stopping to ask.
   *
   * Empty by default: nothing is waved through until somebody says so.
   */
  @Column({ type: 'jsonb', default: [], name: 'auto_approve_tools' })
  autoApproveTools: string[];

  /** Feed the organization's own best-performing posts into the prompt. */
  @Column({ type: 'boolean', default: true, name: 'use_performance_signals' })
  usePerformanceSignals: boolean;

  /**
   * Feed tracked competitors' best posts in as well.
   *
   * Off by default and deliberately so: it sends third-party content to the
   * model, which is a decision an organization should make knowingly rather
   * than inherit.
   */
  @Column({ type: 'boolean', default: false, name: 'use_competitor_signals' })
  useCompetitorSignals: boolean;
}
