import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `UPDATE OF col` triggers fire whenever the column is in the SET list, even with
 * the same value. A sync re-saves every post (media_urls included), so each one
 * announced a storage change and every open tab refetched storage about once a
 * second. Now updates announce only when the value actually changed.
 */
export class NotifyOnlyRealStorageChanges1775783000000 implements MigrationInterface {
  name = 'NotifyOnlyRealStorageChanges1775783000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_posts_media ON "posts"`);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_posts_media
      AFTER INSERT OR DELETE ON "posts"
      FOR EACH ROW EXECUTE FUNCTION soocify_notify_org_change('storage')
    `);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_posts_media_update
      AFTER UPDATE OF "media_urls" ON "posts"
      FOR EACH ROW WHEN (OLD.media_urls IS DISTINCT FROM NEW.media_urls)
      EXECUTE FUNCTION soocify_notify_org_change('storage')
    `);

    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_media_assets ON "media_assets"`);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_media_assets
      AFTER INSERT OR DELETE ON "media_assets"
      FOR EACH ROW EXECUTE FUNCTION soocify_notify_org_change('storage')
    `);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_media_assets_update
      AFTER UPDATE OF "size_bytes" ON "media_assets"
      FOR EACH ROW WHEN (OLD.size_bytes IS DISTINCT FROM NEW.size_bytes)
      EXECUTE FUNCTION soocify_notify_org_change('storage')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_posts_media_update ON "posts"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_posts_media ON "posts"`);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_posts_media
      AFTER INSERT OR DELETE OR UPDATE OF "media_urls" ON "posts"
      FOR EACH ROW EXECUTE FUNCTION soocify_notify_org_change('storage')
    `);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_media_assets_update ON "media_assets"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_media_assets ON "media_assets"`);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_media_assets
      AFTER INSERT OR DELETE OR UPDATE OF "size_bytes" ON "media_assets"
      FOR EACH ROW EXECUTE FUNCTION soocify_notify_org_change('storage')
    `);
  }
}
