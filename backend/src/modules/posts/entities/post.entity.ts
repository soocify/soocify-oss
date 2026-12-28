import { Entity, Column, ManyToOne, OneToMany, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { ContentType, PostStatus } from '../../../common/enums';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';
import { Client } from '../../clients/entities/client.entity';

// Database column names (snake_case)
type PostColumns = {
  readonly ORGANIZATION_ID: 'organization_id';
  readonly CLIENT_ID: 'client_id';
  readonly CREATED_BY_ID: 'created_by';
  readonly CONTENT_TYPE: 'content_type';
  readonly MEDIA_URLS: 'media_urls';
  readonly LINK_URL: 'link_url';
  readonly IS_TEMPLATE: 'is_template';
  readonly TEMPLATE_NAME: 'template_name';
};

const COLUMNS: PostColumns = {
  ORGANIZATION_ID: 'organization_id',
  CLIENT_ID: 'client_id',
  CREATED_BY_ID: 'created_by',
  CONTENT_TYPE: 'content_type',
  MEDIA_URLS: 'media_urls',
  LINK_URL: 'link_url',
  IS_TEMPLATE: 'is_template',
  TEMPLATE_NAME: 'template_name',
};

@Entity('posts')
@Index('idx_posts_organization', ['organizationId'])
@Index('idx_posts_client', ['clientId'])
@Index('idx_posts_status', ['status'])
@Index('idx_posts_created_by', ['createdById'])
@Index('idx_posts_created_at', ['createdAt'])
export class Post extends BaseEntity {
  @Column({ type: 'uuid', name: COLUMNS.ORGANIZATION_ID })
  organizationId: string;

  @ManyToOne(() => Organization)
  @JoinColumn({ name: COLUMNS.ORGANIZATION_ID })
  organization: Organization;

  @Column({ type: 'uuid', nullable: true, name: COLUMNS.CLIENT_ID })
  clientId: string;

  @ManyToOne(() => Client, { nullable: true })
  @JoinColumn({ name: COLUMNS.CLIENT_ID })
  client: Client;

  @Column({ type: 'uuid', nullable: true, name: COLUMNS.CREATED_BY_ID })
  createdById: string;

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: COLUMNS.CREATED_BY_ID })
  createdBy: User;

  /** The marketplace engagement this post was made for, when a hired creator tagged one. */
  @Column({ type: 'uuid', nullable: true, name: 'engagement_id' })
  engagementId: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  title: string;

  @Column({ type: 'text', nullable: true })
  content: string;

  @Column({
    type: 'enum',
    enum: ContentType,
    default: ContentType.TEXT,
    name: COLUMNS.CONTENT_TYPE,
  })
  contentType: ContentType;

  @Column({ type: 'text', array: true, nullable: true, name: COLUMNS.MEDIA_URLS })
  mediaUrls: string[];

  @Column({ type: 'text', array: true, nullable: true })
  hashtags: string[];

  @Column({ type: 'text', array: true, nullable: true })
  mentions: string[];

  @Column({ type: 'text', nullable: true, name: COLUMNS.LINK_URL })
  linkUrl: string;

  @Column({
    type: 'enum',
    enum: PostStatus,
    default: PostStatus.DRAFT,
  })
  status: PostStatus;

  @Column({ type: 'boolean', default: false, name: COLUMNS.IS_TEMPLATE })
  isTemplate: boolean;

  @Column({ type: 'varchar', length: 255, nullable: true, name: COLUMNS.TEMPLATE_NAME })
  templateName: string;

  /**
   * The queue this post belongs to. A post with a category does not carry its own
   * publish time: the category's slots decide when it goes out.
   */
  @Column({ type: 'uuid', nullable: true, name: 'category_id' })
  categoryId: string | null;

  /**
   * Loaded where the category has to be shown rather than merely obeyed — the
   * calendar colours a post by its category, and a bare id cannot do that.
   */
  @ManyToOne(() => ContentCategory, { nullable: true })
  @JoinColumn({ name: 'category_id' })
  category: ContentCategory | null;

  /**
   * Where it sits in its category's queue. Lower goes first; publishing an
   * evergreen post pushes it to the back by stamping it with the current time.
   */
  @Column({ type: 'timestamptz', nullable: true, name: 'queued_at' })
  queuedAt: Date | null;

  /** After this, an evergreen post stops being recycled. Null means no end. */
  @Column({ type: 'timestamptz', nullable: true, name: 'expires_at' })
  expiresAt: Date | null;

  /** How many times the queue has sent this one out. */
  @Column({ type: 'int', default: 0, name: 'publish_count' })
  publishCount: number;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_published_at' })
  lastPublishedAt: Date | null;

  /**
   * Posted as a comment on the post itself, right after it publishes. Where the
   * link goes when a link in the caption would cost reach.
   */
  @Column({ type: 'text', nullable: true, name: 'first_comment' })
  firstComment: string | null;

  @Column({ type: 'jsonb', default: {} })
  metadata: Record<string, any>;

  // Relations are defined in separate files to avoid circular dependencies
  @OneToMany(() => PostVersion, (version) => version.post)
  versions: PostVersion[];

  @OneToMany(() => PostPlatform, (platform) => platform.post)
  platforms: PostPlatform[];

  @OneToMany(() => PostSchedule, (schedule) => schedule.post)
  schedules: PostSchedule[];
}

// Import these after the class definition to avoid circular dependencies
import { ContentCategory } from '../../content-categories/entities/content-category.entity';
import { PostVersion } from './post-version.entity';
import { PostPlatform } from './post-platform.entity';
import { PostSchedule } from './post-schedule.entity';