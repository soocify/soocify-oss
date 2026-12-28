import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';
import { IS_PUBLIC_KEY } from '../../modules/auth/decorators/public.decorator';
import { PermissionsService } from '../../modules/permissions/permissions.service';
import { UserRole } from '../enums';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private permissionsService: PermissionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // A route marked @Public has no session by design, so a permission cannot be
    // checked against one. This has to be honoured here and not only in JwtAuthGuard:
    // permissions are usually declared once on the controller and inherited by every
    // route, so a @Public route on such a controller still arrives here — and, finding
    // no user, was refused with "User not authenticated".
    //
    // That is what broke the OAuth callbacks. They are reached by the platform
    // redirecting the browser, with no token to send, and they identify the account
    // from the signed `state` parameter instead.
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredPermissions || requiredPermissions.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('User not authenticated');
    }

    // SUPER_ADMIN bypasses all permission checks
    if (user.role === UserRole.SUPER_ADMIN) {
      return true;
    }

    // Check each required permission
    for (const permission of requiredPermissions) {
      const [resource, action] = permission.split(':');

      if (!resource || !action) {
        throw new ForbiddenException(`Invalid permission format: ${permission}`);
      }

      const hasPermission = await this.permissionsService.checkPermission(
        user.role,
        resource,
        action,
        user.organizationId,
        // Their organization's own role, where they have one. The enum is passed too and
        // still answers for users predating roles.
        user.roleId,
        // Last, who they are: an exception made for this person specifically overrules
        // the role in both directions.
        user.id,
      );

      if (!hasPermission) {
        throw new ForbiddenException(
          `You do not have permission to perform this action. Required: ${permission}`,
        );
      }
    }

    return true;
  }
}
