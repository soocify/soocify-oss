import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Media Studio: let a workspace organise its files, and put the studio in the menu.
 *
 * - name: what the person calls the file (defaults to the uploaded file name).
 * - collection: one folder-like group per file, e.g. "Brand", "Q1 launch".
 * - tags: free labels for search and filtering.
 */
export class AddMediaLibraryOrganisation1775784000000 implements MigrationInterface {
  name = 'AddMediaLibraryOrganisation1775784000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "name" varchar(255)`);
    await queryRunner.query(`ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "collection" varchar(80)`);
    await queryRunner.query(
      `ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "tags" text[] NOT NULL DEFAULT '{}'`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_media_assets_org_collection" ON "media_assets" ("organization_id", "collection")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_media_assets_tags" ON "media_assets" USING GIN ("tags")`,
    );

    await queryRunner.query(`
      INSERT INTO "sidebar_items" ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider", "allowed_account_types", "required_permission")
      SELECT 'Media', '/media', 'PhotoLibrary', 22, true, false,
             '["platform", "company", "agency", "creator"]'::jsonb, 'posts:write'
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/media')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/media'`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_media_assets_tags"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_media_assets_org_collection"`);
    await queryRunner.query(`ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "tags"`);
    await queryRunner.query(`ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "collection"`);
    await queryRunner.query(`ALTER TABLE "media_assets" DROP COLUMN IF EXISTS "name"`);
  }
}
