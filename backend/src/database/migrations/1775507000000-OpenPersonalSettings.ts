import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Settings is two pages wearing one name.
 *
 * Organization and Approvals configure the account; Notifications, Security
 * (sessions and devices) and Appearance are the member's own preferences.
 * Gating the whole page behind `settings:read` and the admin roles denied every
 * other member their own theme and their own session list — things nobody else
 * should be deciding for them.
 *
 * So the page opens to every role, and the organization-level tabs are gated
 * inside it by `settings:read` instead.
 */
export class OpenPersonalSettings1775507000000 implements MigrationInterface {
  name = 'OpenPersonalSettings1775507000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_roles" = '["super_admin", "admin", "manager", "content_creator", "viewer", "client"]'::jsonb,
          "required_permission" = NULL,
          "description" = 'Your preferences, and — with permission — the account''s settings'
      WHERE "path" = '/settings'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_roles" = '["super_admin", "admin"]'::jsonb,
          "required_permission" = 'settings:read'
      WHERE "path" = '/settings'
    `);
  }
}
