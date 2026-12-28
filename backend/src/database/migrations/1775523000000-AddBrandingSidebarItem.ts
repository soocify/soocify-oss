import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Put Branding in the menu.
 *
 * Guarded by settings:update rather than settings:read: seeing the page is
 * pointless for someone who cannot change what it holds, and the name on a
 * client's emails is not a casual setting.
 */
export class AddBrandingSidebarItem1775523000000 implements MigrationInterface {
  name = 'AddBrandingSidebarItem1775523000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "sidebar_items" ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider", "allowed_account_types", "required_permission")
      SELECT 'Branding', '/branding', 'Palette', 122, true, false,
             '["platform", "company", "agency"]'::jsonb, 'settings:update'
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/branding')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/branding'`);
  }
}
