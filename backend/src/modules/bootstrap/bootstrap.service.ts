import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { PermissionsService } from '../permissions/permissions.service';
import { OrganizationMembersService } from '../organizations/organization-members.service';
import { AccountType, UserRole } from '../../common/enums';

/**
 * Everything a client needs to render its first screen, in one response.
 *
 * A cold start used to cost six or more round trips — user, organization,
 * memberships, permissions, sidebar, plan, credits — each with its own latency.
 * On a desktop that is invisible. On a phone on mobile data it is the difference
 * between an app that opens and one that shows a spinner.
 *
 * Each section is resolved independently and a failure in one does not fail the
 * request: a bootstrap that returns nothing because the credit balance timed out
 * is worse than one that returns everything else and lets the client retry that
 * part. Every section is therefore nullable, and the client is expected to cope.
 */
@Injectable()
export class BootstrapService {
  private readonly logger = new Logger(BootstrapService.name);

  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(Organization)
    private readonly organizations: Repository<Organization>,
    private readonly permissions: PermissionsService,
    private readonly members: OrganizationMembersService,
  ) {}

  async bootstrap(userId: string) {
    const user = await this.users.findOne({
      where: { id: userId },
      relations: ['organization'],
    });
    if (!user) throw new NotFoundException('User not found');

    const organization = user.organization
      ?? (user.organizationId
        ? await this.organizations.findOne({ where: { id: user.organizationId } })
        : null);

    const accountType = (organization?.accountType as AccountType) ?? AccountType.COMPANY;
    const role = user.role as UserRole;

    // In parallel, because none of these depend on each other and the whole point
    // of this endpoint is one wait rather than several.
    const [permissions, sidebar, memberships] =
      await Promise.all([
        this.safe('permissions', () =>
          this.permissions.getUserPermissions(role, user.organizationId, user.roleId ?? null, user.id),
        ),
        this.safe('sidebar', () =>
          this.permissions.getSidebarForUser(
            role,
            accountType,
            user.organizationId,
            user.id,
            user.roleId ?? null,
          ),
        ),
        this.safe('memberships', () => this.members.listForUser(user)),
      ]);

    return {
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        avatarUrl: user.avatarUrl ?? null,
        isVerified: user.isVerified,
        isActive: user.isActive,
        twoFactorEnabled: user.twoFactorEnabled,
        mustChangePassword: user.mustChangePassword,
      },
      organization: organization
        ? {
            id: organization.id,
            name: organization.name,
            slug: organization.slug,
            accountType: organization.accountType,
            logoUrl: organization.logoUrl ?? null,
          }
        : null,
      memberships: memberships ?? [],
      // Flattened to `resource:action`, which is the form the clients compare
      // against. Sending the objects would make every check a find().
      permissions: Array.isArray(permissions)
        ? permissions.map((p) => `${p.resource}:${p.action}`)
        : [],
      sidebar: Array.isArray(sidebar)
        ? sidebar.map((item) => ({
            id: item.id,
            label: item.label,
            path: item.path,
            iconName: item.iconName,
            sortOrder: item.sortOrder,
            isDivider: item.isDivider,
            sectionLabel: item.sectionLabel,
            requiredPermission: item.requiredPermission ?? null,
            permitted: (item as { permitted?: boolean }).permitted ?? true,
          }))
        : [],
      serverTime: new Date().toISOString(),
    };
  }

  /**
   * Run one section, and return null rather than throwing if it fails.
   *
   * The whole response failing because one part did would make a cold start less
   * reliable than the six separate requests this replaces, which is the opposite
   * of the point.
   */
  private async safe<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
    try {
      return await fn();
    } catch (error) {
      this.logger.warn(
        `Bootstrap section "${label}" failed: ${error instanceof Error ? error.message : error}`,
      );
      return null;
    }
  }
}
