import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `/integrations` was already taken by the public marketing page listing the
 * networks Soocify supports — it is linked from the footer, the docs and the API
 * page, so it keeps the path. The in-app page (connect Claude, ChatGPT and other
 * agents) moves to `/apps`; two routes cannot resolve to one path.
 */
export class MoveIntegrationsSidebarToApps1775511000000 implements MigrationInterface {
  name = 'MoveIntegrationsSidebarToApps1775511000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sidebar_items" SET "path" = '/apps' WHERE "path" = '/integrations'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sidebar_items" SET "path" = '/integrations' WHERE "path" = '/apps'
    `);
  }
}
