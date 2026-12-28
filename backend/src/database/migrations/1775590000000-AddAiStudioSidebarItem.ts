import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Put AI Studio in the menu, next to Posts.
 *
 * Guarded by posts:write, because everything it does ends as a post — someone
 * who may only read should not be able to spend the organization's credits.
 *
 * Offered to every account type rather than only the paid ones: whether an
 * organization may generate is a plan capability (hasAiGeneration), checked
 * when it generates. Hiding the menu entry by account type would mean the
 * answer lived in two places and could disagree.
 */
export class AddAiStudioSidebarItem1775590000000 implements MigrationInterface {
  name = 'AddAiStudioSidebarItem1775590000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "sidebar_items" ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider", "allowed_account_types", "required_permission")
      SELECT 'AI Studio', '/ai-studio', 'AutoAwesome', 21, true, false,
             '["platform", "company", "agency", "creator"]'::jsonb, 'posts:write'
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/ai-studio')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/ai-studio'`);
  }
}
