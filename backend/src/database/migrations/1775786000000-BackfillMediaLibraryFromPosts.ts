import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Files uploaded before the media library existed are referenced by posts but have
 * no media_assets row, so the library did not show them. This adds a row for every
 * file in our own storage (keys like images/<uuid>.jpg) that a post uses.
 *
 * Size is recorded as 0: the true size is not known without fetching each file, and
 * guessing would change the storage meter.
 */
export class BackfillMediaLibraryFromPosts1775786000000 implements MigrationInterface {
  name = 'BackfillMediaLibraryFromPosts1775786000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "media_assets"
        ("organization_id", "storage_key", "url", "size_bytes", "mime_type", "source", "created_by_id", "name", "created_at")
      SELECT DISTINCT ON (key)
        p."organization_id",
        key,
        u,
        0,
        CASE lower(substring(key from '\\.([A-Za-z0-9]+)$'))
          WHEN 'jpg' THEN 'image/jpeg' WHEN 'jpeg' THEN 'image/jpeg' WHEN 'png' THEN 'image/png'
          WHEN 'gif' THEN 'image/gif' WHEN 'webp' THEN 'image/webp' WHEN 'heic' THEN 'image/heic'
          WHEN 'mp4' THEN 'video/mp4' WHEN 'mov' THEN 'video/quicktime' WHEN 'webm' THEN 'video/webm'
          WHEN 'm4v' THEN 'video/x-m4v'
          ELSE NULL
        END,
        'backfill',
        p."created_by",
        regexp_replace(key, '^.*/', ''),
        p."created_at"
      FROM "posts" p,
           unnest(p."media_urls") AS u,
           LATERAL (SELECT substring(u from '^https?://[^/]+/((images|videos|documents)/[0-9a-f-]{36}\\.[A-Za-z0-9]+)$') AS key) k
      WHERE key IS NOT NULL AND p."organization_id" IS NOT NULL
      ORDER BY key, p."created_at" ASC
      ON CONFLICT ("storage_key") DO NOTHING
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "media_assets" WHERE "source" = 'backfill'`);
  }
}
