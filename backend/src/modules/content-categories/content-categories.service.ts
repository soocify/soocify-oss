import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ContentCategory } from './entities/content-category.entity';
import { CategoryTimeSlot } from './entities/category-time-slot.entity';
import { PostVariation } from './entities/post-variation.entity';
import { Post } from '../posts/entities/post.entity';
import { HashtagCollection } from '../content-sources/entities/hashtag-collection.entity';
import { Client } from '../clients/entities/client.entity';
import { PostStatus } from '../../common/enums';
import { ContentQueueService } from './content-queue.service';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';

export interface CategoryInput {
  name: string;
  description?: string | null;
  color?: string;
  recycle?: boolean;
  /**
   * The hashtag set posts in this category carry by default. Null clears it, which is
   * why the field is nullable rather than merely optional — `undefined` means "leave as
   * it is", and the two have to be told apart on update.
   */
  hashtagCollectionId?: string | null;
  clientId?: string | null;
  slots?: { dayOfWeek: number; timeOfDay: string }[];
}

@Injectable()
export class ContentCategoriesService {
  constructor(
    @InjectRepository(ContentCategory)
    private readonly categoryRepository: Repository<ContentCategory>,
    @InjectRepository(CategoryTimeSlot)
    private readonly slotRepository: Repository<CategoryTimeSlot>,
    @InjectRepository(PostVariation)
    private readonly variationRepository: Repository<PostVariation>,
    @InjectRepository(Post)
    private readonly postRepository: Repository<Post>,
    private readonly queueService: ContentQueueService,
    private readonly limits: SubscriptionLimitsService,
  ) {}

  /** A hashtag set must belong to the same organization as the category. */
  private async assertHashtagCollection(organizationId: string, id: string | null | undefined) {
    if (!id) return;
    const found = await this.categoryRepository.manager.getRepository(HashtagCollection).exist({
      where: { id, organizationId },
    });
    if (!found) throw new NotFoundException('Hashtag collection not found');
  }

  private async assertClient(organizationId: string, id: string | null | undefined) {
    if (!id) return;
    const found = await this.categoryRepository.manager.getRepository(Client).exist({
      where: { id, organizationId },
    });
    if (!found) throw new NotFoundException('Client not found');
  }

  /** Categories with their slots and how many posts are waiting in each. */
  async findAll(organizationId: string, clientId?: string) {
    const categories = await this.categoryRepository.find({
      where: clientId ? { organizationId, clientId } : { organizationId },
      relations: ['slots', 'hashtagCollection'],
      order: { sortOrder: 'ASC', createdAt: 'ASC' },
    });

    const overLimit = await this.overPlanLimitIds(organizationId);

    return Promise.all(
      categories.map(async (category) => ({
        ...category,
        slots: (category.slots || []).sort(
          (a, b) => a.dayOfWeek - b.dayOfWeek || a.timeOfDay.localeCompare(b.timeOfDay),
        ),
        queuedPosts: await this.postRepository.count({
          where: { categoryId: category.id, isTemplate: false },
        }),
        // Stamped by the server so every picker agrees about which queues the
        // plan still covers.
        isOverPlanLimit: overLimit.has(category.id),
      })),
    );
  }

  /**
   * Categories beyond what the plan covers.
   *
   * A downgrade does not delete queues — that would throw away the customer's
   * scheduling work. The allowance is filled oldest-first, the same rule the
   * channels use, so the set is stable rather than reshuffling on every edit.
   */
  private async overPlanLimitIds(organizationId: string): Promise<Set<string>> {
    return new Set(); // no plan limits in the self-hosted edition
  }

  /** Refuse to queue into a category the plan no longer covers. */
  async assertCategoryWithinPlan(organizationId: string, categoryId: string): Promise<void> {
    const overLimit = await this.overPlanLimitIds(organizationId);
    if (overLimit.has(categoryId)) {
      throw new ForbiddenException(
        'This category queue is not covered by your current plan. Upgrade, or remove another queue, to use it again.',
      );
    }
  }

  async findOne(organizationId: string, id: string): Promise<ContentCategory> {
    const category = await this.categoryRepository.findOne({
      where: { id, organizationId },
      relations: ['slots', 'hashtagCollection'],
    });

    if (!category) {
      throw new NotFoundException('Category not found');
    }

    return category;
  }

  async create(organizationId: string, input: CategoryInput): Promise<ContentCategory> {
    // Before anything is written, so a refusal leaves no half-made category.
    await this.limits.assertCapability(organizationId, 'hasContentQueue', 'Content queues');
    await this.limits.checkLibraryLimit(organizationId, 'categories');
    await this.assertHashtagCollection(organizationId, input.hashtagCollectionId);
    await this.assertClient(organizationId, input.clientId);

    const category = await this.categoryRepository.save(
      this.categoryRepository.create({
        organizationId,
        clientId: input.clientId ?? null,
        name: input.name,
        description: input.description ?? null,
        color: input.color || '#1976d2',
        recycle: input.recycle ?? false,
        hashtagCollectionId: input.hashtagCollectionId ?? null,
      }),
    );

    if (input.slots?.length) {
      await this.replaceSlots(category.id, input.slots);
    }

    return this.findOne(organizationId, category.id);
  }

  async update(organizationId: string, id: string, input: Partial<CategoryInput>) {
    const category = await this.findOne(organizationId, id);
    await this.assertHashtagCollection(organizationId, input.hashtagCollectionId);

    Object.assign(category, {
      name: input.name ?? category.name,
      description: input.description ?? category.description,
      color: input.color ?? category.color,
      recycle: input.recycle ?? category.recycle,
      // Undefined leaves it alone; null clears it. `??` alone would make clearing
      // impossible, since null would fall through to the existing value.
      hashtagCollectionId:
        input.hashtagCollectionId === undefined
          ? category.hashtagCollectionId
          : input.hashtagCollectionId,
    });

    await this.categoryRepository.save(category);

    if (input.slots) {
      await this.replaceSlots(category.id, input.slots);
    }

    return this.findOne(organizationId, id);
  }

  /**
   * Deleting a category leaves its posts alone — they simply fall out of the
   * queue (the foreign key nulls their category), which is recoverable. Removing
   * someone's content because they tidied up a bucket would not be.
   */
  async remove(organizationId: string, id: string) {
    const category = await this.findOne(organizationId, id);
    await this.categoryRepository.remove(category);
    return { message: 'Category deleted. Its posts are still in your library.' };
  }

  private async replaceSlots(categoryId: string, slots: { dayOfWeek: number; timeOfDay: string }[]) {
    for (const slot of slots) {
      if (slot.dayOfWeek < 0 || slot.dayOfWeek > 6) {
        throw new BadRequestException('Day of week must be between 0 (Sunday) and 6 (Saturday)');
      }
      if (!/^\d{2}:\d{2}$/.test(slot.timeOfDay)) {
        throw new BadRequestException(`"${slot.timeOfDay}" is not a time of day (use HH:MM)`);
      }
    }

    await this.slotRepository.delete({ categoryId });

    if (!slots.length) return;

    // Duplicates in the request would violate the unique constraint; the last one
    // typed wins, which is what a person editing a grid expects.
    const unique = new Map(slots.map((slot) => [`${slot.dayOfWeek}-${slot.timeOfDay}`, slot]));

    await this.slotRepository.save(
      [...unique.values()].map((slot) =>
        this.slotRepository.create({
          categoryId,
          dayOfWeek: slot.dayOfWeek,
          timeOfDay: slot.timeOfDay,
          isActive: true,
        }),
      ),
    );
  }

  // ---------------------------------------------------------------------------
  // Queue membership
  // ---------------------------------------------------------------------------

  /** Put a post into a category's queue, at the back. */
  async addPost(organizationId: string, categoryId: string, postId: string, expiresAt?: string) {
    if (!postId) throw new BadRequestException('postId is required');
    const category = await this.findOne(organizationId, categoryId);

    const post = await this.postRepository.findOne({ where: { id: postId, organizationId } });
    if (!post) {
      throw new NotFoundException('Post not found');
    }

    post.categoryId = category.id;
    post.queuedAt = new Date();
    post.expiresAt = expiresAt ? new Date(expiresAt) : post.expiresAt;
    await this.postRepository.save(post);

    return { message: `Added to ${category.name}` };
  }

  async removePost(organizationId: string, postId: string) {
    const post = await this.postRepository.findOne({ where: { id: postId, organizationId } });
    if (!post) {
      throw new NotFoundException('Post not found');
    }

    post.categoryId = null;
    post.queuedAt = null;
    await this.postRepository.save(post);

    return { message: 'Removed from the queue' };
  }

  /** What is waiting in a category, in the order it will go out. */
  async queue(organizationId: string, categoryId: string) {
    await this.findOne(organizationId, categoryId);

    const posts = await this.postRepository.find({
      where: { categoryId, isTemplate: false },
      order: { queuedAt: 'ASC', createdAt: 'ASC' },
      take: 100,
    });

    return posts.map((post) => ({
      id: post.id,
      title: post.title,
      content: post.content?.slice(0, 200),
      status: post.status,
      publishCount: post.publishCount,
      lastPublishedAt: post.lastPublishedAt,
      expiresAt: post.expiresAt,
      expired: Boolean(post.expiresAt && post.expiresAt < new Date()),
    }));
  }

  /** Fill this organization's slots now, rather than waiting for the next sweep. */
  async fillNow(organizationId: string) {
    const categories = await this.categoryRepository.find({
      where: { organizationId, isActive: true },
      relations: ['slots', 'hashtagCollection'],
    });

    let scheduled = 0;
    for (const category of categories) {
      scheduled += await this.queueService.fillCategory(category);
    }

    return { categories: categories.length, scheduled };
  }

  // ---------------------------------------------------------------------------
  // Variations
  // ---------------------------------------------------------------------------

  async listVariations(organizationId: string, postId: string) {
    await this.requirePost(organizationId, postId);
    return this.variationRepository.find({
      where: { postId },
      order: { sortOrder: 'ASC', createdAt: 'ASC' },
    });
  }

  async addVariation(organizationId: string, postId: string, content: string, mediaUrls?: string[]) {
    await this.requirePost(organizationId, postId);

    if (!content?.trim()) {
      throw new BadRequestException('A variation needs some text');
    }

    const count = await this.variationRepository.count({ where: { postId } });

    return this.variationRepository.save(
      this.variationRepository.create({
        postId,
        content: content.trim(),
        mediaUrls: mediaUrls?.length ? mediaUrls : null,
        sortOrder: count,
      }),
    );
  }

  async removeVariation(organizationId: string, postId: string, variationId: string) {
    await this.requirePost(organizationId, postId);
    await this.variationRepository.delete({ id: variationId, postId });
    return { message: 'Variation removed' };
  }

  private async requirePost(organizationId: string, postId: string): Promise<Post> {
    const post = await this.postRepository.findOne({ where: { id: postId, organizationId } });
    if (!post) {
      throw new NotFoundException('Post not found');
    }
    return post;
  }
}
