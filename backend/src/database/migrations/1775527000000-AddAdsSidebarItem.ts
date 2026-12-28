import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Put Ads in the menu.
 *
 * Guarded by analytics:read, because the page is reporting first — what was spent
 * and what it bought. Pausing a campaign and boosting a post are separately gated
 * on posts:publish in the controller, so someone who may only read sees the numbers
 * and cannot move money.
 */
export class AddAdsSidebarItem1775527000000 implements MigrationInterface {
  name = 'AddAdsSidebarItem1775527000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "sidebar_items" ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider", "allowed_account_types", "required_permission")
      SELECT 'Ads', '/ads', 'Campaign', 62, true, false,
             '["platform", "company", "agency"]'::jsonb, 'analytics:read'
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/ads')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/ads'`);
  }
}
