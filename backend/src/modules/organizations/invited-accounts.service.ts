import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccountType, BillingCycle, PaymentStatus, UserRole } from '../../common/enums';
import { Organization } from './entities/organization.entity';
import { User } from '../users/entities/user.entity';
import { MembershipStatus, OrganizationMember } from './entities/organization-member.entity';

/**
 * Creating an account for somebody who arrived through an invitation.
 *
 * They get their own workspace as well as the membership they were invited into. That is
 * not a formality: an account whose only membership belongs to someone else has nowhere
 * of its own to go, and would be left with no organization at all the day that membership
 * is removed. Their own workspace is also what makes switching between organizations
 * meaningful rather than a list of one.
 *
 * Everything is done in one transaction. A half-created account — a user with no
 * organization, or an organization with no roles — is worse than a failed signup, because
 * the address is then taken and the invitation cannot be retried.
 */
@Injectable()
export class InvitedAccountsService {
  private readonly logger = new Logger(InvitedAccountsService.name);

  constructor(private readonly dataSource: DataSource) {}

  async createInvitedAccount(input: {
    email: string;
    firstName: string;
    lastName: string;
    password: string;
  }): Promise<User> {
    return this.dataSource.transaction(async manager => {
      const workspaceName = `${input.firstName}'s workspace`;

      const organization = await manager.save(
        manager.create(Organization, {
          name: workspaceName,
          slug: await this.uniqueSlug(manager, input.firstName, input.email),
          accountType: AccountType.COMPANY,
          contactEmail: input.email,
          isActive: true,
          subscriptionStatus: 'active',
        }),
      );

      // The same seeding registration does, so their workspace has real roles rather
      // than an empty roles table.
      await manager.query(
        `INSERT INTO "roles" ("organization_id", "name", "slug", "description", "base_role", "is_system", "is_default", "sort_order", "applies_to_account_types")
         SELECT $1, t."name", t."slug", t."description", t."base_role", true, t."is_default", t."sort_order", t."applies_to_account_types"
         FROM "roles" t
         WHERE t."organization_id" IS NULL
           AND (t."applies_to_account_types" IS NULL OR t."applies_to_account_types" @> to_jsonb($2::text))`,
        [organization.id, AccountType.COMPANY],
      );

      await manager.query(
        `INSERT INTO "role_permissions" ("role", "permission_id", "organization_id", "is_granted", "role_id")
         SELECT rp."role", rp."permission_id", $1, rp."is_granted", r."id"
         FROM "role_permissions" rp
         JOIN "roles" r ON r."slug" = rp."role"::text AND r."organization_id" = $1
         JOIN "permissions" p ON p."id" = rp."permission_id"
         WHERE rp."role_id" IS NULL AND rp."organization_id" IS NULL
           -- Templates hold every permission because they are copied into every account
           -- type. A company workspace must not come away holding Clients or platform Admin.
           AND (jsonb_array_length(p."applies_to_account_types") = 0
                OR p."applies_to_account_types" @> to_jsonb($2::text))
         ON CONFLICT DO NOTHING`,
        [organization.id, AccountType.COMPANY],
      );

      const [adminRole] = await manager.query(
        `SELECT "id" FROM "roles" WHERE "organization_id" = $1 AND "slug" = 'admin' LIMIT 1`,
        [organization.id],
      );

      const user = await manager.save(
        manager.create(User, {
          email: input.email,
          // Hashed by the entity's insert hook, the same as every other signup path.
          passwordHash: input.password,
          firstName: input.firstName,
          lastName: input.lastName,
          organizationId: organization.id,
          role: UserRole.ADMIN,
          roleId: adminRole?.id ?? null,
          isActive: true,
          // They chose this password themselves, so there is nothing to force a change of.
          mustChangePassword: false,
          emailVerified: true,
        }),
      );

      // Their own workspace membership, alongside the invited one added by the caller.
      // Saved through the entity rather than raw SQL: the insert has to carry the id the
      // save above generated, and going through the repository keeps that automatic.
      await manager.save(
        manager.create(OrganizationMember, {
          userId: user.id,
          organizationId: organization.id,
          role: UserRole.ADMIN,
          roleId: adminRole?.id ?? null,
          isActive: true,
          joinedAt: new Date(),
          status: MembershipStatus.ACCEPTED,
        }),
      );

      this.logger.log(`Created account ${input.email} with its own workspace ${organization.id}`);

      return user;
    });
  }

  /** A slug nobody is using yet, derived from their name and falling back to the address. */
  private async uniqueSlug(manager: any, firstName: string, email: string): Promise<string> {
    const base =
      `${firstName}-workspace`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || email.split('@')[0].replace(/[^a-z0-9]+/gi, '-').toLowerCase();

    let slug = base;
    let suffix = 2;

    while (await manager.findOne(Organization, { where: { slug } })) {
      slug = `${base}-${suffix++}`;
    }

    return slug;
  }
}
