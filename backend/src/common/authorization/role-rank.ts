import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '../enums';

/**
 * Nobody hands out more access than they hold.
 *
 * This lived inside RolesService, which meant it only guarded the one path that created
 * roles. Inviting somebody took a role straight from the request body and wrote it to
 * the membership, so an organization administrator could invite an address they owned as
 * `super_admin`, accept their own invitation, and come back as the platform operator —
 * every `@Roles(SUPER_ADMIN)` endpoint, and a PermissionsGuard that skips all checks for
 * that role.
 *
 * Pulled out as a plain function so every path that grants a role can share it, without
 * OrganizationsModule and PermissionsModule having to import each other.
 */

/** How much each role can reach. Only the ordering matters. */
const RANK: Record<UserRole, number> = {
  [UserRole.SUPER_ADMIN]: 5,
  [UserRole.ADMIN]: 4,
  [UserRole.MANAGER]: 3,
  [UserRole.CONTENT_CREATOR]: 2,
  [UserRole.CLIENT]: 1,
  [UserRole.VIEWER]: 0,
};

/**
 * Check that `actorRole` may grant `requested`, and that the organization may hold it.
 *
 * Returns the role so callers can use it as the value they go on to store, making it
 * awkward to check and then write something else.
 */
export function assertCanGrantRole(
  requested: UserRole,
  actorRole: UserRole,
  accountType?: string,
): UserRole {
  // An unknown value is not a role. Without this an unvalidated body could carry any
  // string through: it ranks as 0, passes the comparison below, and is written to the
  // membership as-is.
  if (!Object.prototype.hasOwnProperty.call(RANK, requested)) {
    throw new ForbiddenException(`${requested} is not a role`);
  }

  // super_admin is the platform operator's role, not the top of a customer's
  // organization. 27 endpoints are guarded by it alone — platform settings, the credit
  // queue that mints credits for anyone — and the coarse guards compare only the enum,
  // so it inside a customer organization would hand them the platform.
  if (requested === UserRole.SUPER_ADMIN && accountType && accountType !== 'platform') {
    throw new ForbiddenException(
      'Owner is the highest role available in an organization. Platform administration is separate.',
    );
  }

  if ((RANK[requested] ?? 0) > (RANK[actorRole] ?? 0)) {
    throw new ForbiddenException(
      `You cannot grant more access than your own (${actorRole}).`,
    );
  }

  return requested;
}
