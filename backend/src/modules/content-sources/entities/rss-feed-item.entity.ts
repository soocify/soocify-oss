import { Entity, Column, ManyToOne, JoinColumn, Index, Unique } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { RssFeed } from './rss-feed.entity';
import { Post } from '../../posts/entities/post.entity';

/**
 * One item already taken from a feed.
 *
 * Kept so an item is imported exactly once, whatever the feed does with its
 * ordering or how often it is polled. The guid is the feed's own id for the item,
 * falling back to the link when a feed omits one.
 */
@Entity('rss_feed_items')
@Unique('uq_rss_feed_items_guid', ['feedId', 'guid'])
@Index('idx_rss_feed_items_feed', ['feedId'])
export class RssFeedItem extends BaseEntity {
  @Column({ type: 'uuid', name: 'feed_id' })
  feedId: string;

  @ManyToOne(() => RssFeed, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'feed_id' })
  feed: RssFeed;

  @Column({ type: 'varchar', length: 500 })
  guid: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  title: string | null;

  @Column({ type: 'text', nullable: true })
  link: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'published_at' })
  publishedAt: Date | null;

  @Column({ type: 'uuid', nullable: true, name: 'post_id' })
  postId: string | null;

  @ManyToOne(() => Post, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'post_id' })
  post: Post | null;
}
