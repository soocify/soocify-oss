import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stop an organization's Owner from being a platform administrator.
 *
 * The seeded "Owner" role was given base_role `super_admin`, which is the platform
 * operator's role, not the top of a customer's organization. 27 endpoints are guarded by
 * `@Roles(SUPER_ADMIN)` alone — platform settings, the exchange-rate refresh, the credit
 * request queue that mints credits for any organization — and a coarse guard compares
 * only the enum. Assigning a customer's own Owner role would therefore have handed them
 * the platform.
 *
 * Nobody held it outside the platform organization, so this changes no one's access
 * today; it closes the door before somebody walks through it.
 *
 * The platform organization keeps its Owner as super_admin: there, it is exactly right.
 */
export class OwnerIsNotPlatformAdmin1775513000000 implements MigrationInterface {
  name = 'OwnerIsNotPlatformAdmin1775513000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Customer-owned Owner roles become organization administrators.
    await queryRunner.query(`
      UPDATE "roles" r
      SET "base_role" = 'admin',
          "description" = 'Full access to everything in this organization, including billing.'
      FROM "organizations" o
      WHERE r."organization_id" = o."id"
        AND r."base_role" = 'super_admin'
        AND o."account_type" <> 'platform'
    `);

    // Memberships pointing at those roles carry the enum too, and must agree with it.
    await queryRunner.query(`
      UPDATE "organization_members" m
      SET "role" = 'admin'
      FROM "roles" r, "organizations" o
      WHERE m."role_id" = r."id"
        AND r."organization_id" = o."id"
        AND m."role" = 'super_admin'
        AND o."account_type" <> 'platform'
    `);

    // The template every new organization is seeded from.
    await queryRunner.query(`
      UPDATE "roles"
      SET "base_role" = 'admin',
          "description" = 'Full access to everything in this organization, including billing.'
      WHERE "organization_id" IS NULL
        AND "slug" = 'super_admin'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "roles"
      SET "base_role" = 'super_admin'
      WHERE "slug" = 'super_admin'
    `);
  }
}
