import 'reflect-metadata';
import { PostsController } from './posts.controller';
import { ContentPlanController } from './content-plan.controller';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';

/**
 * What each posts and content-plan route requires. Signed in used to be enough, so a
 * Viewer could create, delete, publish and approve through the API. The guard reads
 * the route's own permission first and falls back to the controller's.
 */
const required = (controller: any, method: string): string[] =>
  Reflect.getMetadata(PERMISSIONS_KEY, controller.prototype[method]) ??
  Reflect.getMetadata(PERMISSIONS_KEY, controller);

describe('posts and content-plan permissions', () => {
  it.each([
    ['getPostById', 'posts:read'],
    ['createPost', 'posts:write'],
    ['submitForApproval', 'posts:write'],
    ['schedulePost', 'posts:schedule'],
    ['cancelScheduledPost', 'posts:schedule'],
    ['updatePost', 'posts:update'],
    ['deleteScheduledPost', 'posts:delete'],
    // Approval, not the route, decides whether a Content Creator may publish now.
    ['publishNow', 'posts:write'],
    ['retryFailedPlatforms', 'posts:write'],
    ['retryFailedPlatform', 'posts:write'],
    ['repostPost', 'posts:write'],
    ['approvePost', 'posts:approve'],
    ['rejectPost', 'posts:approve'],
  ])('PostsController.%s needs %s', (method, permission) => {
    expect(required(PostsController, method)).toEqual([permission]);
  });

  it.each([
    ['getContentPlans', 'calendar:read'],
    ['createContentPlan', 'calendar:write'],
    ['updateContentPlan', 'calendar:update'],
    ['deleteContentPlan', 'calendar:delete'],
  ])('ContentPlanController.%s needs %s', (method, permission) => {
    expect(required(ContentPlanController, method)).toEqual([permission]);
  });
});
