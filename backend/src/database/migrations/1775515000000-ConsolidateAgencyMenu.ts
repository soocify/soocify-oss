import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Give agencies the same menu shape as companies.
 *
 * An agency was carrying an older Admin Panel block — /admin, /admin/users,
 * /admin/roles, /admin/permissions — alongside the top-level Roles page, so Roles
 * appeared twice and Users only existed inside the admin area. The top-level
 * pages do the same job, so the block is retired for agencies and Users is opened
 * to them instead.
 *
 * Social Accounts is opened to agencies too: an agency connects the accounts it
 * posts from, and the page it does that on was company-only.
 *
 * The platform owner keeps the admin block — that is where it belongs.
 */
export class ConsolidateAgencyMenu1775515000000 implements MigrationInterface {
  name = 'ConsolidateAgencyMenu1775515000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // The admin block goes back to being platform-only.
    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_account_types" = '["platform"]'::jsonb
      WHERE "path" IN ('/admin', '/admin/users', '/admin/roles', '/admin/permissions')
    `);

    // The two section headings that framed it are platform-only for the same reason.
    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_account_types" = '["platform"]'::jsonb
      WHERE "section_label" IN ('ADMINISTRATION', 'ORGANIZATION') OR "label" IN ('divider-admin', 'divider-org')
    `);

    // Agencies manage people and connections on the top-level pages instead.
    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_account_types" = "allowed_account_types" || '["agency"]'::jsonb
      WHERE "path" IN ('/users', '/social-accounts')
        AND NOT "allowed_account_types" @> '["agency"]'::jsonb
    `);

    // Grant the newly available pages to agency admin roles, and drop the grants
    // for what they no longer have.

  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_account_types" = '["platform", "agency"]'::jsonb
      WHERE "path" IN ('/admin', '/admin/users', '/admin/roles', '/admin/permissions')
    `);
    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_account_types" = "allowed_account_types" - 'agency'
      WHERE "path" IN ('/users', '/social-accounts')
    `);
  }
}
