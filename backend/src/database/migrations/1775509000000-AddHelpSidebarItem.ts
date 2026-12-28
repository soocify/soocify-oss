import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The Help centre in the menu, for every account type and every role.
 *
 * Help that only administrators can reach helps the people least likely to be
 * stuck, so this row carries no permission and no role restriction — the same
 * reasoning that opened personal settings to everyone.
 */
export class AddHelpSidebarItem1775509000000 implements MigrationInterface {
  name = 'AddHelpSidebarItem1775509000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "sidebar_items"
        ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider",
         "allowed_account_types", "allowed_roles", "required_permission", "description")
      SELECT
        'Help', '/help', 'HelpOutline', 200, true, false,
        '[]'::jsonb, '[]'::jsonb, NULL,
        'Step-by-step guides for every part of Soocify'
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/help')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/help'`);
  }
}
