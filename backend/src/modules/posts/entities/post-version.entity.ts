import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Post } from './post.entity';
import { User } from '../../users/entities/user.entity';

// Database column names (snake_case)
type PostVersionColumns = {
  readonly POST_ID: 'post_id';
  readonly VERSION_NUMBER: 'version_number';
  readonly MEDIA_URLS: 'media_urls';
  readonly EDITED_BY_ID: 'edited_by';
  readonly CHANGE_NOTES: 'change_notes';
};

const COLUMNS: PostVersionColumns = {
  POST_ID: 'post_id',
  VERSION_NUMBER: 'version_number',
  MEDIA_URLS: 'media_urls',
  EDITED_BY_ID: 'edited_by',
  CHANGE_NOTES: 'change_notes',
};

@Entity('post_versions')
@Index('idx_post_versions_post', ['postId'])
export class PostVersion extends BaseEntity {
  @Column({ type: 'uuid', name: COLUMNS.POST_ID })
  postId: string;

  @ManyToOne(() => Post, (post) => post.versions, { onDelete: 'CASCADE' })
  @JoinColumn({ name: COLUMNS.POST_ID })
  post: Post;

  @Column({ type: 'integer', name: COLUMNS.VERSION_NUMBER })
  versionNumber: number;

  @Column({ type: 'text', nullable: true })
  content: string;

  @Column({ type: 'text', array: true, nullable: true, name: COLUMNS.MEDIA_URLS })
  mediaUrls: string[];

  @Column({ type: 'uuid', nullable: true, name: COLUMNS.EDITED_BY_ID })
  editedById: string;

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: COLUMNS.EDITED_BY_ID })
  editedBy: User;

  @Column({ type: 'text', nullable: true, name: COLUMNS.CHANGE_NOTES })
  changeNotes: string;
}