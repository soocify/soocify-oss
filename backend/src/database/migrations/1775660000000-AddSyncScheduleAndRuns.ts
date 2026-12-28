import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A sync allowance per plan, and a schedule the customer controls.
 *
 * Syncing was a blanket nightly job: every account in the deployment refreshed
 * at 2AM regardless of what the organization paid for, and the manual button
 * had no ceiling at all. So the cheapest plan and the most expensive one got
 * the same thing, and "how often can we refresh" — a real difference between
 * tiers — was not something a plan could express.
 *
 * Three parts. Organizations get a schedule of their own: times of day, read in
 * their own timezone. Every run is recorded, because an allowance shared
 * between the schedule and the button can only be counted if both are written
 * down. And plans get `maxDailySyncs`, seeded so the entry tier keeps one run a
 * day and paid tiers get three.
 */
export class AddSyncScheduleAndRuns1775660000000 implements MigrationInterface {
  name = 'AddSyncScheduleAndRuns1775660000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "organizations"
        ADD COLUMN IF NOT EXISTS "auto_sync_enabled" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "auto_sync_times" jsonb NOT NULL DEFAULT '[]'
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "organizations"."auto_sync_times" IS
        'Local times of day as HH:MM, read in this organization''s timezone. How many entries are allowed is the plan''s maxDailySyncs.'
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "social_account_sync_runs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "social_account_id" uuid,
        "user_id" uuid,
        "trigger" character varying(16) NOT NULL,
        "scope" character varying(16) NOT NULL,
        "kind" character varying(16) NOT NULL,
        "status" character varying(16) NOT NULL DEFAULT 'succeeded',
        "accounts_synced" integer NOT NULL DEFAULT 0,
        "posts_imported" integer NOT NULL DEFAULT 0,
        "error" text,
        "local_date" date NOT NULL,
        CONSTRAINT "PK_social_account_sync_runs" PRIMARY KEY ("id"),
        CONSTRAINT "FK_social_sync_runs_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    // The only question this table is asked on the hot path: how many runs has
    // this organization had today.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_social_sync_runs_org_day"
        ON "social_account_sync_runs" ("organization_id", "local_date")
    `);

    // The entry tiers keep one refresh a day; paid tiers get three. Written as
    // a seed rather than a default so an administrator can change any of them
    // from the plan form afterwards without a migration.
    await queryRunner.query(`
      UPDATE "subscription_plans"
         SET "limits" = coalesce("limits", '{}'::jsonb) || '{"maxDailySyncs": 1}'::jsonb
       WHERE lower("name") LIKE '%free%'
    `);

    await queryRunner.query(`
      UPDATE "subscription_plans"
         SET "limits" = coalesce("limits", '{}'::jsonb) || '{"maxDailySyncs": 3}'::jsonb
       WHERE lower("name") NOT LIKE '%free%'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "subscription_plans" SET "limits" = "limits" - 'maxDailySyncs'
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS "social_account_sync_runs"`);
    await queryRunner.query(`
      ALTER TABLE "organizations"
        DROP COLUMN IF EXISTS "auto_sync_times",
        DROP COLUMN IF EXISTS "auto_sync_enabled"
    `);
  }
}
