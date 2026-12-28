import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Postgres NOTIFY on the changes the Platform Admin screens count: organizations
 * (sign-ups, approvals, activation), users and posts. OrgChangesListener LISTENs on
 * `platform_changed` and pushes `platform:changed` to platform admins' sockets, which
 * replaces the 60s pending-approvals poll and the 30s overview poll.
 *
 * Statement-level, so a bulk write costs one notification.
 * Payload: "organizations" | "users" | "posts"
 */
export class AddPlatformChangeNotifyTriggers1775782000000 implements MigrationInterface {
  name = 'AddPlatformChangeNotifyTriggers1775782000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION soocify_notify_platform_change() RETURNS trigger AS $$
      BEGIN
        PERFORM pg_notify('platform_changed', TG_ARGV[0]);
        RETURN NULL;
      END
      $$ LANGUAGE plpgsql;
    `);
    await queryRunner.query(`
      CREATE TRIGGER soocify_platform_change_organizations
      AFTER INSERT OR DELETE OR UPDATE OF "approval_status", "is_active" ON "organizations"
      FOR EACH STATEMENT EXECUTE FUNCTION soocify_notify_platform_change('organizations')
    `);
    await queryRunner.query(`
      CREATE TRIGGER soocify_platform_change_users
      AFTER INSERT OR DELETE ON "users"
      FOR EACH STATEMENT EXECUTE FUNCTION soocify_notify_platform_change('users')
    `);
    await queryRunner.query(`
      CREATE TRIGGER soocify_platform_change_posts
      AFTER INSERT OR DELETE ON "posts"
      FOR EACH STATEMENT EXECUTE FUNCTION soocify_notify_platform_change('posts')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_platform_change_posts ON "posts"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_platform_change_users ON "users"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_platform_change_organizations ON "organizations"`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS soocify_notify_platform_change()`);
  }
}
