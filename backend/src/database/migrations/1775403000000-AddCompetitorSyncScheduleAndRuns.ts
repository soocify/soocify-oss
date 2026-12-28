import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-competitor sync schedules, and a record of what each run cost.
 *
 * Two things this adds that the nightly job could not express:
 *
 *  - A schedule per account rather than one time for the whole deployment. Auto-sync is
 *    off by default, because a run now spends credits and enabling it for every existing
 *    competitor on deploy would charge people for something they never asked for.
 *  - A row per run. Competitor scraping is the only feature here that spends metered
 *    residential bandwidth, and its cost varies by an order of magnitude between a quiet
 *    Page and a busy one, so "what did this cost and why" has to be answerable per run
 *    rather than inferred from a balance going down.
 */
export class AddCompetitorSyncScheduleAndRuns1775403000000 implements MigrationInterface {
  name = 'AddCompetitorSyncScheduleAndRuns1775403000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "competitor_accounts"
        ADD COLUMN "auto_sync_enabled" boolean NOT NULL DEFAULT false,
        ADD COLUMN "auto_sync_at" character varying(5),
        ADD COLUMN "auto_sync_days" integer NOT NULL DEFAULT 30,
        ADD COLUMN "last_auto_sync_on" date
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "competitor_accounts"."auto_sync_at" IS
        'Local time of day as HH:MM, read in the organization timezone. Null when auto sync is off.'
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "competitor_accounts"."last_auto_sync_on" IS
        'Organization-local date of the last automatic run. Guards against a second run when the scheduler ticks twice inside the same window.'
    `);

    await queryRunner.query(`
      CREATE TABLE "competitor_sync_runs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "competitor_account_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "user_id" uuid,
        "trigger" character varying(20) NOT NULL,
        "status" character varying(20) NOT NULL,
        "days" integer NOT NULL,
        "posts_found" integer NOT NULL DEFAULT 0,
        "posts_stored" integer NOT NULL DEFAULT 0,
        "credits_charged" numeric(10,4) NOT NULL DEFAULT 0,
        "duration_ms" integer,
        "via" character varying(120),
        "error" text,
        CONSTRAINT "PK_competitor_sync_runs" PRIMARY KEY ("id"),
        CONSTRAINT "FK_competitor_sync_runs_account" FOREIGN KEY ("competitor_account_id")
          REFERENCES "competitor_accounts"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_competitor_sync_runs_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    // The two questions asked of this table: "what has this competitor been doing" and
    // "what has this organization spent". Both are time-ordered.
    await queryRunner.query(`
      CREATE INDEX "idx_competitor_sync_runs_account"
        ON "competitor_sync_runs" ("competitor_account_id", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_competitor_sync_runs_org"
        ON "competitor_sync_runs" ("organization_id", "created_at" DESC)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "competitor_sync_runs"`);
    await queryRunner.query(`
      ALTER TABLE "competitor_accounts"
        DROP COLUMN "auto_sync_enabled",
        DROP COLUMN "auto_sync_at",
        DROP COLUMN "auto_sync_days",
        DROP COLUMN "last_auto_sync_on"
    `);
  }
}
