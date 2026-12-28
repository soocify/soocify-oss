import { ForbiddenException } from '@nestjs/common';
import { PostsService } from './posts.service';
import { ContentPlanService } from './content-plan.service';
import { PostStatus, UserRole } from '../../common/enums';

/**
 * A Content Creator edits anyone's work, deletes only their own, and publishes now
 * only while approvals are off (or once the post is approved).
 */
describe('Content Creator rules', () => {
  const creator = { id: 'creator-1', role: UserRole.CONTENT_CREATOR, roleId: null };

  // Only what publishNow and deleteScheduledPost touch before the rules apply.
  const postsService = (post: any, approvalOn: boolean) => {
    const service = Object.create(PostsService.prototype) as any;
    service.logger = { log: () => undefined };
    service.publishGate = { assertCanPublish: async () => undefined };
    service.subscriptionLimits = {
      checkSubscriptionExpiration: async () => undefined,
      assertChannelsWithinPlan: async () => undefined,
    };
    service.postRepository = { findOne: async () => post, delete: async () => undefined };
    service.requiresApproval = async () => approvalOn;
    return service as PostsService;
  };

  it('cannot publish an unapproved post now while approvals are on', async () => {
    const post = { id: 'p', status: PostStatus.DRAFT, platforms: [] };
    await expect(
      postsService(post, true).publishNow('p', 'org', creator),
    ).rejects.toThrow(ForbiddenException);
  });

  it('gets past the approval rule while approvals are off, or once approved', async () => {
    // Past the rule, publishing stops at "no platform", which proves the rule let it through.
    const draft = { id: 'p', status: PostStatus.DRAFT, platforms: [] };
    await expect(postsService(draft, false).publishNow('p', 'org', creator)).rejects.toThrow(
      'Add at least one connected platform',
    );
    const approved = { id: 'p', status: PostStatus.APPROVED, platforms: [] };
    await expect(postsService(approved, true).publishNow('p', 'org', creator)).rejects.toThrow(
      'Add at least one connected platform',
    );
  });

  it('deletes only their own posts', async () => {
    const someoneElses = { id: 'p', status: PostStatus.DRAFT, createdById: 'other' };
    await expect(
      postsService(someoneElses, false).deleteScheduledPost('p', 'org', creator),
    ).rejects.toThrow(ForbiddenException);

    const own = { id: 'p', status: PostStatus.DRAFT, createdById: 'creator-1' };
    await expect(postsService(own, false).deleteScheduledPost('p', 'org', creator)).resolves.toMatchObject({
      success: true,
    });
  });

  it('deletes only their own planned content', async () => {
    const plans = (plan: any) =>
      new ContentPlanService(
        { findOne: async () => plan, remove: async () => undefined, delete: async () => undefined } as any,
        {} as any,
        {} as any,
      );
    await expect(
      plans({ id: 'c', createdById: 'other' }).deleteContentPlan('c', 'org', creator),
    ).rejects.toThrow(ForbiddenException);
  });
});
