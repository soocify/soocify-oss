import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stop granting the two sidebar dividers as if they were pages.
 *
 * Dividers are drawn between sections; they are not entries anyone can be given
 * or refused, and the role editor does not list them. Granting all 26 items to
 * admin roles therefore left the editor reading "Sidebar (26 of 24)" — two grants
 * it had no checkbox for.
 */
export class DropDividerSidebarGrants1775512000000 implements MigrationInterface {
  name = 'DropDividerSidebarGrants1775512000000';

  public async up(queryRunner: QueryRunner): Promise<void> {

    await queryRunner.query(`
      DELETE FROM "user_sidebar_access" ua
      USING "sidebar_items" si
      WHERE si."id" = ua."sidebar_item_id" AND si."is_divider" = true
    `);
  }

  public async down(): Promise<void> {
    // Nothing to put back: a divider grant never meant anything.
  }
}
