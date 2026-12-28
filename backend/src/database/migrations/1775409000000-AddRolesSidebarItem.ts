import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Register the Roles page as a sidebar item.
 *
 * The sidebar is filtered against this table: an entry the layout knows about but the
 * database does not is hidden from everyone, including the admins who need it. Sorted
 * next to Users, which is where people look for it.
 */
export class AddRolesSidebarItem1775409000000 implements MigrationInterface {
  name = 'AddRolesSidebarItem1775409000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "sidebar_items" ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider")
      SELECT 'Roles', '/roles', 'Badge', 55, true, false
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/roles')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/roles'`);
  }
}
