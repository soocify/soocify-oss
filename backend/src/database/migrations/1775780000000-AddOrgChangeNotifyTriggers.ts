import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Postgres NOTIFY on every change the dashboard shell displays: social accounts,
 * storage (media assets and post media) and credits (organization balance and
 * AI-credit settings, and the subscription that sets allowances and limits).
 *
 * Triggers rather than calls in the services, because these tables are written from
 * many places — repository.update() calls, token refreshes, insight syncs — and a
 * missed one would leave every open tab stale. OrgChangesListener LISTENs on the
 * channel and pushes `org:changed` to the organization's sockets.
 *
 * Payload: {"org": "<organization uuid>", "resources": "social-accounts" | "storage" | "credits" | "credits,storage"}
 * NOTIFY collapses identical payloads within a transaction, so bulk updates cost one.
 */
export class AddOrgChangeNotifyTriggers1775780000000 implements MigrationInterface {
  name = 'AddOrgChangeNotifyTriggers1775780000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION soocify_notify_org_change() RETURNS trigger AS $$
      DECLARE
        org uuid;
      BEGIN
        IF TG_TABLE_NAME = 'organizations' THEN
          org := COALESCE(NEW.id, OLD.id);
        ELSIF TG_OP = 'DELETE' THEN
          org := OLD.organization_id;
        ELSE
          org := NEW.organization_id;
        END IF;
        IF org IS NOT NULL THEN
          PERFORM pg_notify(
            'org_changed',
            json_build_object('org', org, 'resources', TG_ARGV[0])::text
          );
        END IF;
        RETURN NULL;
      END
      $$ LANGUAGE plpgsql;
    `);

    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_social_accounts
      AFTER INSERT OR UPDATE OR DELETE ON "social_accounts"
      FOR EACH ROW EXECUTE FUNCTION soocify_notify_org_change('social-accounts')
    `);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_media_assets
      AFTER INSERT OR DELETE OR UPDATE OF "size_bytes" ON "media_assets"
      FOR EACH ROW EXECUTE FUNCTION soocify_notify_org_change('storage')
    `);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_posts_media
      AFTER INSERT OR DELETE OR UPDATE OF "media_urls" ON "posts"
      FOR EACH ROW EXECUTE FUNCTION soocify_notify_org_change('storage')
    `);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_org_credits
      AFTER UPDATE OF "credit_balance", "credits_exhausted", "settings" ON "organizations"
      FOR EACH ROW EXECUTE FUNCTION soocify_notify_org_change('credits')
    `);
    await queryRunner.query(`
      CREATE TRIGGER soocify_org_change_subscriptions
      AFTER INSERT OR UPDATE OR DELETE ON "subscriptions"
      FOR EACH ROW EXECUTE FUNCTION soocify_notify_org_change('credits,storage')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_subscriptions ON "subscriptions"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_org_credits ON "organizations"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_posts_media ON "posts"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_media_assets ON "media_assets"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS soocify_org_change_social_accounts ON "social_accounts"`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS soocify_notify_org_change()`);
  }
}
