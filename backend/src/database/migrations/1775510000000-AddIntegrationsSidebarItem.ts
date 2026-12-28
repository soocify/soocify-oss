import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The integrations page: how to drive Soocify from Claude, ChatGPT, Perplexity,
 * Cursor and the rest through the MCP server.
 *
 * Scoped like the developer page it sits beside — connecting an assistant means
 * issuing an API key, which is an administrator's decision.
 */
export class AddIntegrationsSidebarItem1775510000000 implements MigrationInterface {
  name = 'AddIntegrationsSidebarItem1775510000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "sidebar_items"
        ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider",
         "allowed_account_types", "allowed_roles", "required_permission", "description")
      SELECT
        'Integrations', '/integrations', 'Extension', 190, true, false,
        COALESCE(
          (SELECT "allowed_account_types" FROM "sidebar_items" WHERE "path" = '/developer' LIMIT 1),
          '["platform", "company", "agency", "creator"]'::jsonb
        ),
        '["super_admin", "admin"]'::jsonb,
        'developer:read',
        'Connect Soocify to Claude, ChatGPT and other tools'
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/integrations')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/integrations'`);
  }
}
