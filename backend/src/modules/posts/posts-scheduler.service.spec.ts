import { BadRequestException } from '@nestjs/common';
import { PostsSchedulerService } from './posts-scheduler.service';
import { PostStatus, ScheduleFrequency } from '../../common/enums';

const DAY = 24 * 60 * 60 * 1000;

describe('PostsSchedulerService publish hold', () => {
  const makeSchedule = (overrides: any = {}) => ({
    frequency: ScheduleFrequency.ONCE,
    scheduledFor: new Date(),
    isActive: true,
    post: { id: 'post-1', organizationId: 'org-1', status: PostStatus.SCHEDULED, platforms: [] },
    ...overrides,
  }) as any;

  const build = (checkSubscriptionExpiration = jest.fn().mockResolvedValue(undefined)) => {
    const scheduleRepo = { save: jest.fn(async (s) => s) };
    const postRepo = { save: jest.fn(async (p) => p) };
    const socialAccountsService = { publishPost: jest.fn() };
    const notifications = { notifyPostMissed: jest.fn() };
    const subscriptionLimits = {
      checkSubscriptionExpiration,
      // The step after the hold and the lateness check. Throwing here stops the test there.
      overPlanLimitChannelIds: jest.fn().mockRejectedValue(new Error('past the hold')),
    };
    const service = new PostsSchedulerService(
      scheduleRepo as any, postRepo as any, {} as any, {} as any,
      socialAccountsService as any,
      notifications as any,
      { canPublish: jest.fn().mockResolvedValue(true) } as any,
      subscriptionLimits as any,
      {} as any, {} as any, {} as any, {} as any,
    );
    return { service: service as any, scheduleRepo, postRepo, socialAccountsService, notifications, subscriptionLimits };
  };

  it('holds a post when the subscription has lapsed', async () => {
    const { service, socialAccountsService, subscriptionLimits } = build(
      jest.fn().mockRejectedValue(new BadRequestException('Your free trial ended.')),
    );

    await expect(service.publishPost(makeSchedule())).resolves.toBe(false);
    expect(subscriptionLimits.checkSubscriptionExpiration).toHaveBeenCalledWith('org-1');
    expect(subscriptionLimits.overPlanLimitChannelIds).not.toHaveBeenCalled();
    expect(socialAccountsService.publishPost).not.toHaveBeenCalled();
  });

  it('carries on when the subscription is current and the post is on time', async () => {
    const { service, subscriptionLimits } = build();

    await expect(service.publishPost(makeSchedule())).rejects.toThrow('past the hold');
    expect(subscriptionLimits.overPlanLimitChannelIds).toHaveBeenCalledWith('org-1');
  });

  it('still publishes a post under 3 days late', async () => {
    const { service, subscriptionLimits } = build();

    await expect(
      service.publishPost(makeSchedule({ scheduledFor: new Date(Date.now() - 2 * DAY) })),
    ).rejects.toThrow('past the hold');
    expect(subscriptionLimits.overPlanLimitChannelIds).toHaveBeenCalled();
  });

  it('returns a one-off post over 3 days late to draft and emails instead of publishing', async () => {
    const { service, subscriptionLimits, notifications } = build();
    const scheduledFor = new Date(Date.now() - 4 * DAY);
    const schedule = makeSchedule({ scheduledFor });

    await expect(service.publishPost(schedule)).resolves.toBe(true);
    expect(schedule.isActive).toBe(false);
    expect(schedule.post.status).toBe(PostStatus.DRAFT);
    expect(notifications.notifyPostMissed).toHaveBeenCalledWith(schedule.post, scheduledFor);
    expect(subscriptionLimits.overPlanLimitChannelIds).not.toHaveBeenCalled();
  });

  it('skips a recurring schedule forward to its next future run without publishing', async () => {
    const { service, subscriptionLimits, notifications } = build();
    const schedule = makeSchedule({
      frequency: ScheduleFrequency.DAILY,
      scheduledFor: new Date(Date.now() - 30 * DAY),
    });

    await expect(service.publishPost(schedule)).resolves.toBe(true);
    expect(schedule.isActive).toBe(true);
    expect(schedule.scheduledFor.getTime()).toBeGreaterThan(Date.now());
    expect(schedule.scheduledFor.getTime()).toBeLessThanOrEqual(Date.now() + DAY);
    expect(subscriptionLimits.overPlanLimitChannelIds).not.toHaveBeenCalled();
    expect(notifications.notifyPostMissed).not.toHaveBeenCalled();
  });

  it('ends a custom schedule that has no interval rather than looping forever', async () => {
    const { service } = build();
    const schedule = makeSchedule({
      frequency: ScheduleFrequency.CUSTOM,
      frequencyDetails: {},
      scheduledFor: new Date(Date.now() - 10 * DAY),
    });

    await expect(service.publishPost(schedule)).resolves.toBe(true);
    expect(schedule.isActive).toBe(false);
  });
});
