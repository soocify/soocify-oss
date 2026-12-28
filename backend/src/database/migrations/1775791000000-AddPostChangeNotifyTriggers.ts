import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Push post changes to everyone in the workspace, as accounts, credits and storage
 * already are (AddOrgChangeNotifyTriggers): a teammate creates, edits, schedules,
 * approves, publishes or deletes a post, and every open post list, calendar and
 * dashboard refreshes, instead of waiting for a 5-minute cache or a tab switch.
 *
 * Only changes someone would see in a list fire. Analytics syncs, retry counters and
 * the scheduler's own bookkeeping (metadata, analytics, last_run_at, next_run_at)
 * do not, or every sync would make every member's browser refetch.
 *
 * post_platforms and post_schedules carry no organization, so theirs is looked up
 * through the post.
 */
export class AddPostChangeNotifyTriggers1775791000000 implements MigrationInterface {
  name = 'AddPostChangeNotifyTriggers1775791000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION soocify_notify_post_child_change() RETURNS trigger AS $$
      DECLARE
        org uuid;
      BEGIN
        SELECT organization_id INTO org FROM posts WHERE id = COALESCE(NEW.post_id, OLD.post_id);
        IF org IS NOT NULL THEN
          PERFORM pg_notify('org_changed', json_build_object('org', org, 'resources', 'posts')::text);
        END IF;
        RETURN NULL;
      END
      $$ LANGUAGE plpgsql;
    `);

    // posts: created or deleted, or a field a list shows changed.
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_posts
      AFTER INSERT OR DELETE ON "posts"
      FOR EACH ROW EXECUTE FUNCTION soocify_notify_org_change('posts')
    `);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_posts_update
      AFTER UPDATE ON "posts"
      FOR EACH ROW WHEN (
        OLD.status IS DISTINCT FROM NEW.status
        OR OLD.title IS DISTINCT FROM NEW.title
        OR OLD.content IS DISTINCT FROM NEW.content
        OR OLD.media_urls IS DISTINCT FROM NEW.media_urls
        OR OLD.client_id IS DISTINCT FROM NEW.client_id
        OR OLD.category_id IS DISTINCT FROM NEW.category_id
        OR OLD.queued_at IS DISTINCT FROM NEW.queued_at
        OR OLD.last_published_at IS DISTINCT FROM NEW.last_published_at
        OR OLD.is_template IS DISTINCT FROM NEW.is_template
      )
      EXECUTE FUNCTION soocify_notify_org_change('posts')
    `);

    // post_platforms: which channels, and how each one's publish went.
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_post_platforms
      AFTER INSERT OR DELETE ON "post_platforms"
      FOR EACH ROW EXECUTE FUNCTION soocify_notify_post_child_change()
    `);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_post_platforms_update
      AFTER UPDATE ON "post_platforms"
      FOR EACH ROW WHEN (
        OLD.publish_status IS DISTINCT FROM NEW.publish_status
        OR OLD.published_at IS DISTINCT FROM NEW.published_at
        OR OLD.published_url IS DISTINCT FROM NEW.published_url
        OR OLD.is_enabled IS DISTINCT FROM NEW.is_enabled
      )
      EXECUTE FUNCTION soocify_notify_post_child_change()
    `);

    // post_schedules: when it goes out.
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_post_schedules
      AFTER INSERT OR DELETE ON "post_schedules"
      FOR EACH ROW EXECUTE FUNCTION soocify_notify_post_child_change()
    `);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_post_schedules_update
      AFTER UPDATE ON "post_schedules"
      FOR EACH ROW WHEN (
        OLD.scheduled_for IS DISTINCT FROM NEW.scheduled_for
        OR OLD.timezone IS DISTINCT FROM NEW.timezone
        OR OLD.is_active IS DISTINCT FROM NEW.is_active
      )
      EXECUTE FUNCTION soocify_notify_post_child_change()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_post_schedules_update ON "post_schedules"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_post_schedules ON "post_schedules"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_post_platforms_update ON "post_platforms"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_post_platforms ON "post_platforms"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_posts_update ON "posts"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_posts ON "posts"`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS soocify_notify_post_child_change()`);
  }
}
