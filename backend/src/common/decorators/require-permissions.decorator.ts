import { SetMetadata } from '@nestjs/common';

export const PERMISSIONS_KEY = 'permissions';

/**
 * Decorator to require specific permissions for an endpoint
 * @param permissions - Array of required permissions in format "resource:action"
 *
 * @example
 * @RequirePermissions('posts:write', 'posts:update')
 * async createPost() {  }
 */
export const RequirePermissions = (...permissions: string[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);
