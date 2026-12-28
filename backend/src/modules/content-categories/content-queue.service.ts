import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThanOrEqual, Repository } from 'typeorm';
import { ContentCategory } from './entities/content-category.entity';
import { CategoryTimeSlot } from './entities/category-time-slot.entity';
import { PostVariation } from './entities/post-variation.entity';
import { Post } from '../posts/entities/post.entity';
import { PostSchedule } from '../posts/entities/post-schedule.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { PostStatus, ScheduleFrequency } from '../../common/enums';

/**
 * The queue: it turns "this category publishes on Tuesdays at 09:30" into actual
 * scheduled posts, and puts evergreen posts back when they have gone out.
 *
 * Nothing here publishes. It creates the same `post_schedules` rows a person
 * would create by hand, so the existing publisher, approval gate and per-platform
 * error handling all apply unchanged.
 */
@Injectable()
export class ContentQueueService {
  private readonly logger = new Logger(ContentQueueService.name);

  /** How far ahead slots are turned into scheduled posts. */
  private static readonly HORIZON_HOURS = 48;

  constructor(
    @InjectRepository(ContentCategory)
    private readonly categoryRepository: Repository<ContentCategory>,
    @InjectRepository(CategoryTimeSlot)
    private readonly slotRepository: Repository<CategoryTimeSlot>,
    @InjectRepository(PostVariation)
    private readonly variationRepository: Repository<PostVariation>,
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
    @InjectRepository(PostSchedule)
    private readonly scheduleRepository: Repository<PostSchedule>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
  ) {}

  /**
   * Fill every slot that falls inside the horizon and has not been filled yet.
   *
   * Runs often and does little: each pass only looks at slots whose next
   * occurrence is close, and `lastFilledFor` on the slot is what stops the same
   * occurrence being filled twice.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async fillQueues(): Promise<void> {
    const categories = await this.categoryRepository.find({
      where: { isActive: true },
      relations: ['slots'],
    });

    let filled = 0;

    for (const category of categories) {
      try {
        filled += await this.fillCategory(category);
      } catch (error: any) {
        this.logger.error(`Filling category ${category.id} failed: ${error.message}`);
      }
    }

    if (filled) {
      this.logger.log(`Queue scheduled ${filled} post(s) from category slots`);
    }
  }

  /** One category's slots, for the next couple of days. */
  async fillCategory(category: ContentCategory): Promise<number> {
    const slots = (category.slots || []).filter((slot) => slot.isActive);
    if (!slots.length) return 0;

    const organization = await this.organizationRepository.findOne({
      where: { id: category.organizationId },
    });
    const timezone = organization?.timezone || 'UTC';

    let filled = 0;

    for (const slot of slots) {
      const occurrence = this.nextOccurrence(slot, timezone);
      if (!occurrence) continue;

      // Beyond the horizon: leave it for a later pass, so a queue that is empty
      // today can still be filled by a post added tomorrow.
      if (occurrence.getTime() - Date.now() > ContentQueueService.HORIZON_HOURS * 3600 * 1000) {
        continue;
      }

      // Already dealt with this occurrence.
      if (slot.lastFilledFor && slot.lastFilledFor.getTime() >= occurrence.getTime()) {
        continue;
      }

      const post = await this.nextPostFor(category);
      if (!post) {
        // An empty queue is not an error — the slot simply passes.
        continue;
      }

      await this.schedulePost(post, occurrence, timezone);

      slot.lastFilledFor = occurrence;
      await this.slotRepository.save(slot);
      filled++;
    }

    return filled;
  }

  /**
   * The next post out of a category: whatever has been waiting longest.
   *
   * Posts that have never been queued come first (`queued_at` null), then oldest
   * first — which is also what recycling relies on, since publishing stamps
   * `queued_at` with the current time and sends the post to the back.
   */
  private async nextPostFor(category: ContentCategory): Promise<Post | null> {
    const now = new Date();

    return this.postRepository
      .createQueryBuilder('post')
      .where('post.categoryId = :categoryId', { categoryId: category.id })
      .andWhere('post.isTemplate = false')
      // Approved, never Draft: a queued draft is waiting on review, and taking it
      // would publish content nobody approved. Published is only for recycling.
      .andWhere('post.status IN (:...statuses)', {
        statuses: [PostStatus.APPROVED, PostStatus.PUBLISHED],
      })
      // A post that has gone out already only comes round again in a recycling
      // category, and only while it has not expired.
      .andWhere(
        category.recycle
          ? '(post.expiresAt IS NULL OR post.expiresAt > :now)'
          : 'post.publishCount = 0',
        { now },
      )
      .andWhere(
        // Never take a post that is already waiting on a schedule: it would go
        // out twice.
        `NOT EXISTS (
          SELECT 1 FROM post_schedules ps
          WHERE ps.post_id = post.id AND ps.is_active = true AND ps.scheduled_for > :now
        )`,
        { now },
      )
      .orderBy('post.queuedAt', 'ASC', 'NULLS FIRST')
      .addOrderBy('post.createdAt', 'ASC')
      .getOne();
  }

  /** Book a post into a slot's moment, the same way a person scheduling it would. */
  private async schedulePost(post: Post, when: Date, timezone: string): Promise<void> {
    await this.scheduleRepository.save(
      this.scheduleRepository.create({
        postId: post.id,
        scheduledFor: when,
        timezone,
        frequency: ScheduleFrequency.ONCE,
        isActive: true,
      }),
    );

    post.status = PostStatus.SCHEDULED;
    await this.postRepository.save(post);
  }

  /**
   * Called after a post has been published.
   *
   * A recycling category sends it back to the end of the queue; anything else is
   * done with it. Either way the counters move, which is what the queue orders by.
   */
  async onPublished(post: Post): Promise<void> {
    if (!post.categoryId) return;

    const category = await this.categoryRepository.findOne({ where: { id: post.categoryId } });
    if (!category) return;

    post.publishCount = (post.publishCount || 0) + 1;
    post.lastPublishedAt = new Date();

    if (category.recycle && (!post.expiresAt || post.expiresAt > new Date())) {
      // Back of the queue: the ordering is oldest-first, so "now" is last.
      post.queuedAt = new Date();
    }

    await this.postRepository.save(post);
  }

  /**
   * The wording to publish this time round.
   *
   * With no variations the post's own content is used. With them, the least
   * recently used one wins, so a post that comes round every fortnight does not
   * repeat itself until it has been through them all.
   */
  async contentForPublish(post: Post): Promise<{ content: string; mediaUrls?: string[] }> {
    const variations = await this.variationRepository.find({
      where: { postId: post.id },
      order: { lastUsedAt: 'ASC', sortOrder: 'ASC' },
    });

    if (!variations.length) {
      return { content: post.content, mediaUrls: post.mediaUrls || [] };
    }

    // `NULLS FIRST` is not expressible through find options, so unused ones are
    // picked out here — they should always go before anything already used.
    const unused = variations.find((variation) => !variation.lastUsedAt);
    const chosen = unused || variations[0];

    chosen.lastUsedAt = new Date();
    chosen.useCount = (chosen.useCount || 0) + 1;
    await this.variationRepository.save(chosen);

    return {
      content: chosen.content,
      mediaUrls: chosen.mediaUrls?.length ? chosen.mediaUrls : post.mediaUrls || [],
    };
  }

  /**
   * When a slot next comes round, in real time.
   *
   * The slot's time of day is meant in the organization's timezone, so the wall
   * clock there is what decides — an 09:30 slot for a Kathmandu business is 09:30
   * in Kathmandu whatever the server thinks.
   */
  private nextOccurrence(slot: CategoryTimeSlot, timezone: string): Date | null {
    const [hours, minutes] = slot.timeOfDay.split(':').map(Number);
    if (Number.isNaN(hours) || Number.isNaN(minutes)) return null;

    const now = new Date();

    // Walk the next eight days and take the first matching weekday whose moment
    // is still ahead of us.
    for (let offset = 0; offset <= 8; offset++) {
      const day = new Date(now.getTime() + offset * 24 * 3600 * 1000);
      const localParts = this.partsIn(day, timezone);

      if (localParts.weekday !== slot.dayOfWeek) continue;

      const occurrence = this.momentIn(
        { year: localParts.year, month: localParts.month, day: localParts.day, hours, minutes },
        timezone,
      );

      if (occurrence.getTime() > now.getTime()) return occurrence;
    }

    return null;
  }

  /** The calendar date and weekday a moment falls on, in a given timezone. */
  private partsIn(date: Date, timezone: string) {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
    });

    const parts = Object.fromEntries(
      formatter.formatToParts(date).map((part) => [part.type, part.value]),
    );

    const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    return {
      year: Number(parts.year),
      month: Number(parts.month),
      day: Number(parts.day),
      weekday: weekdays.indexOf(parts.weekday),
    };
  }

  /**
   * The UTC instant for a wall-clock time in a timezone.
   *
   * Built by measuring that zone's offset at roughly the right moment and
   * correcting for it, which handles daylight saving without a date library.
   */
  private momentIn(
    local: { year: number; month: number; day: number; hours: number; minutes: number },
    timezone: string,
  ): Date {
    const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hours, local.minutes);
    const offset = this.offsetOf(new Date(asUtc), timezone);
    return new Date(asUtc - offset);
  }

  /** How far ahead of UTC a timezone is at a given moment, in milliseconds. */
  private offsetOf(date: Date, timezone: string): number {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

    const parts = Object.fromEntries(
      formatter.formatToParts(date).map((part) => [part.type, part.value]),
    );

    const asIfUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour === '24' ? '00' : parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );

    return asIfUtc - date.getTime();
  }
}
