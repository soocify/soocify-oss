import { Entity, Column, ManyToOne, OneToMany, JoinColumn, Index, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { PublishStatus } from '../../../common/enums';
import { Post } from './post.entity';
import { SocialAccount } from '../../social-accounts/entities/social-account.entity';

// Database column names (snake_case)
type PostPlatformColumns = {
  readonly POST_ID: 'post_id';
  readonly SOCIAL_ACCOUNT_ID: 'social_account_id';
  readonly PLATFORM_SPECIFIC_CONTENT: 'platform_specific_content';
  readonly CHARACTER_LIMIT: 'character_limit';
  readonly IS_ENABLED: 'is_enabled';
  readonly PLATFORM_POST_ID: 'platform_post_id';
  readonly PUBLISHED_AT: 'published_at';
  readonly PUBLISH_STATUS: 'publish_status';
  readonly ERROR_MESSAGE: 'error_message';
  readonly PUBLISHED_URL: 'published_url';
  readonly LAST_ATTEMPT_AT: 'last_attempt_at';
  readonly RETRY_COUNT: 'retry_count';
};

const COLUMNS: PostPlatformColumns = {
  POST_ID: 'post_id',
  SOCIAL_ACCOUNT_ID: 'social_account_id',
  PLATFORM_SPECIFIC_CONTENT: 'platform_specific_content',
  CHARACTER_LIMIT: 'character_limit',
  IS_ENABLED: 'is_enabled',
  PLATFORM_POST_ID: 'platform_post_id',
  PUBLISHED_AT: 'published_at',
  PUBLISH_STATUS: 'publish_status',
  ERROR_MESSAGE: 'error_message',
  PUBLISHED_URL: 'published_url',
  LAST_ATTEMPT_AT: 'last_attempt_at',
  RETRY_COUNT: 'retry_count',
};

@Entity('post_platforms')
@Unique(['postId', 'socialAccountId'])
@Index('idx_post_platforms_post', ['postId'])
@Index('idx_post_platforms_account', ['socialAccountId'])
export class PostPlatform extends BaseEntity {
  @Column({ type: 'uuid', name: COLUMNS.POST_ID })
  postId: string;

  @ManyToOne(() => Post, (post) => post.platforms, { onDelete: 'CASCADE' })
  @JoinColumn({ name: COLUMNS.POST_ID })
  post: Post;

  @Column({ type: 'uuid', name: COLUMNS.SOCIAL_ACCOUNT_ID, nullable: true })
  socialAccountId: string;

  @ManyToOne(() => SocialAccount, { onDelete: 'SET NULL' })
  @JoinColumn({ name: COLUMNS.SOCIAL_ACCOUNT_ID })
  socialAccount: SocialAccount;

  @Column({ type: 'text', nullable: true, name: COLUMNS.PLATFORM_SPECIFIC_CONTENT })
  platformSpecificContent: string;

  @Column({ type: 'integer', nullable: true, name: COLUMNS.CHARACTER_LIMIT })
  characterLimit: number;

  @Column({ type: 'boolean', default: true, name: COLUMNS.IS_ENABLED })
  isEnabled: boolean;

  @Column({ type: 'varchar', length: 255, nullable: true, name: COLUMNS.PLATFORM_POST_ID })
  platformPostId: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.PUBLISHED_AT })
  publishedAt: Date;

  @Column({ type: 'enum', enum: PublishStatus, nullable: true, name: COLUMNS.PUBLISH_STATUS })
  publishStatus: PublishStatus;

  @Column({ type: 'text', nullable: true, name: COLUMNS.ERROR_MESSAGE })
  errorMessage: string | null;

  @Column({ type: 'text', nullable: true, name: COLUMNS.PUBLISHED_URL })
  publishedUrl: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: COLUMNS.LAST_ATTEMPT_AT })
  lastAttemptAt: Date | null;

  @Column({ type: 'integer', default: 0, name: COLUMNS.RETRY_COUNT })
  retryCount: number;

  @Column({ type: 'jsonb', default: {} })
  analytics: Record<string, any>;

  // Helper property for backward compatibility
  get content(): string | undefined {
    return this.platformSpecificContent;
  }

  set content(value: string | undefined) {
    if (value !== undefined) {
      this.platformSpecificContent = value;
    }
  }
}