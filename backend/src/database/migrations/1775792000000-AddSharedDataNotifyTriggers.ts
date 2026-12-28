import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The rest of what a workspace shares, pushed the same way as accounts, credits,
 * storage and posts: a teammate changes it, and every open screen showing it
 * refreshes, instead of showing the old answer until someone reloads.
 *
 *   members      organization_members   Users page, seat counts
 *   roles        roles                  Roles page, role pickers
 *   clients      clients                Clients page, agency sidebar
 *   categories   content_categories     Categories page, composer
 *   content-plans content_plans         Calendar
 *   briefs       briefs                 Briefs page
 *   competitors  competitor_accounts    Competitors page
 *   advocacy     advocacy_*             Advocacy page
 *   media        media_assets           Media library (renames, tags, folders)
 *
 * One function for all of them. An update notifies only when something other than
 * the listed bookkeeping columns changed, so syncs, reminder flags and token
 * refreshes do not make every member's browser refetch. Arguments: the resource,
 * then the columns to ignore.
 */
const TABLES: Array<{ table: string; resource: string; ignore: string[] }> = [
  { table: 'organization_members', resource: 'members', ignore: ['updated_at'] },
  { table: 'roles', resource: 'roles', ignore: ['updated_at'] },
  { table: 'clients', resource: 'clients', ignore: ['updated_at'] },
  { table: 'content_categories', resource: 'categories', ignore: ['updated_at'] },
  {
    table: 'content_plans',
    resource: 'content-plans',
    ignore: [
      'updated_at',
      'metadata',
      'day_before_reminder_sent',
      'day_before_reminder_sent_at',
      'two_hour_reminders_sent',
      'last_reminder_sent_at',
    ],
  },
  { table: 'briefs', resource: 'briefs', ignore: ['updated_at'] },
  {
    table: 'competitor_accounts',
    resource: 'competitors',
    ignore: [
      'updated_at',
      'metadata',
      'follower_count',
      'profile_image_url',
      'last_synced_at',
      'last_sync_error',
      'last_auto_sync_on',
      'auto_sync_at',
    ],
  },
  { table: 'advocacy_advocates', resource: 'advocacy', ignore: ['updated_at', 'access_token'] },
  { table: 'advocacy_requests', resource: 'advocacy', ignore: ['updated_at'] },
  { table: 'advocacy_shares', resource: 'advocacy', ignore: ['updated_at'] },
  // Size changes are already sent as storage; this covers renames, tags and folders.
  { table: 'media_assets', resource: 'media', ignore: ['updated_at', 'size_bytes'] },
];

const triggerName = (table: string) => `soocify_org_change_${table}_shared`;

export class AddSharedDataNotifyTriggers1775792000000 implements MigrationInterface {
  name = 'AddSharedDataNotifyTriggers1775792000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION soocify_notify_org_change_diff() RETURNS trigger AS $$
      DECLARE
        org uuid;
        ignored text[] := TG_ARGV[1:array_length(TG_ARGV, 1)];
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          IF (to_jsonb(OLD) - ignored) = (to_jsonb(NEW) - ignored) THEN
            RETURN NULL;
          END IF;
        END IF;
        IF TG_OP = 'DELETE' THEN
          org := OLD.organization_id;
        ELSE
          org := NEW.organization_id;
        END IF;
        IF org IS NOT NULL THEN
          PERFORM pg_notify('org_changed', json_build_object('org', org, 'resources', TG_ARGV[0])::text);
        END IF;
        RETURN NULL;
      END
      $$ LANGUAGE plpgsql;
    `);

    for (const { table, resource, ignore } of TABLES) {
      const args = [resource, ...ignore].map((a) => `'${a}'`).join(', ');
      await queryRunner.query(`DROP TRIGGER IF EXISTS ${triggerName(table)} ON "${table}"`);
      await queryRunner.query(`
        CREATE TRIGGER ${triggerName(table)}
        AFTER INSERT OR UPDATE OR DELETE ON "${table}"
        FOR EACH ROW EXECUTE FUNCTION soocify_notify_org_change_diff(${args})
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const { table } of TABLES) {
      await queryRunner.query(`DROP TRIGGER IF EXISTS ${triggerName(table)} ON "${table}"`);
    }
    await queryRunner.query(`DROP FUNCTION IF EXISTS soocify_notify_org_change_diff()`);
  }
}
