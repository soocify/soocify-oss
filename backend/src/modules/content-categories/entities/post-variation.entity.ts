import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { Post } from '../../posts/entities/post.entity';

/**
 * An alternative wording of a post.
 *
 * An evergreen post that goes out every few weeks with identical text reads as a
 * bot. Variations let the same idea return in different words: each time the post
 * is published the least recently used one is chosen.
 */
@Entity('post_variations')
@Index('idx_post_variations_post', ['postId'])
export class PostVariation extends BaseEntity {
  @Column({ type: 'uuid', name: 'post_id' })
  postId: string;

  @ManyToOne(() => Post, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'post_id' })
  post: Post;

  @Column({ type: 'text' })
  content: string;

  @Column({ type: 'text', array: true, nullable: true, name: 'media_urls' })
  mediaUrls: string[] | null;

  @Column({ type: 'int', default: 0, name: 'sort_order' })
  sortOrder: number;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_used_at' })
  lastUsedAt: Date | null;

  @Column({ type: 'int', default: 0, name: 'use_count' })
  useCount: number;
}
