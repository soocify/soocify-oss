import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Give a creator its own, smaller menu instead of the company one.
 *
 * A creator posts from their own accounts and measures the result: Dashboard,
 * Posts, Calendar, Analytics, Social Accounts and Settings. There is no team to
 * manage (Users, Roles), no agency competitor research (Competitors), and no
 * paid plan to administer yet (Billing).
 *
 * Two rows are repaired while we are here:
 *  - Social Accounts had no sidebar row at all, so nobody could reach the page
 *    from the menu even though every account type needs it.
 *  - Roles had empty allowed_roles and allowed_account_types, which means
 *    "everyone" — so it showed for members whose role the API then refused,
 *    leaving a menu entry that could only fail.
 */
export class ScopeCreatorMenu1775505000000 implements MigrationInterface {
  name = 'ScopeCreatorMenu1775505000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Not part of a creator's workspace.
    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_account_types" = (
        SELECT COALESCE(jsonb_agg(value), '[]'::jsonb)
        FROM jsonb_array_elements("allowed_account_types") AS value
        WHERE value <> '"creator"'::jsonb
      )
      WHERE "path" IN ('/competitors', '/users', '/billing', '/roles')
        AND "allowed_account_types" @> '["creator"]'::jsonb
    `);

    // Roles is an administrator's page; empty lists made it everyone's.
    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_account_types" = '["platform", "company", "agency"]'::jsonb,
          "allowed_roles" = '["super_admin", "admin", "manager"]'::jsonb,
          "required_permission" = COALESCE("required_permission", 'roles:read')
      WHERE "path" = '/roles'
    `);

    // Social Accounts: the page exists, the menu row never did.
    await queryRunner.query(`
      INSERT INTO "sidebar_items"
        ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider",
         "allowed_account_types", "allowed_roles", "required_permission", "description")
      SELECT
        'Social Accounts', '/social-accounts', 'AccountCircle', 60, true, false,
        '["platform", "company", "creator"]'::jsonb,
        '["super_admin", "admin", "manager", "content_creator"]'::jsonb,
        'social_accounts:read',
        'Connect and manage the accounts posts are published to'
      WHERE NOT EXISTS (
        SELECT 1 FROM "sidebar_items" WHERE "path" = '/social-accounts'
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM "sidebar_items"
      WHERE "path" = '/social-accounts' AND "label" = 'Social Accounts'
    `);

    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_account_types" = '[]'::jsonb,
          "allowed_roles" = '[]'::jsonb
      WHERE "path" = '/roles'
    `);

    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_account_types" = "allowed_account_types" || '["creator"]'::jsonb
      WHERE "path" IN ('/competitors', '/users', '/billing')
        AND NOT ("allowed_account_types" @> '["creator"]'::jsonb)
    `);
  }
}
