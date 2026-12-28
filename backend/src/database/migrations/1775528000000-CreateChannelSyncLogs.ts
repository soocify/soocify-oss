import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A record of every sync run, per channel, and why it failed when it did.
 *
 * Until now a refused permission went to the application log as a warning and nowhere
 * else. Nobody outside the server could see it: the inbox showed an empty tab, the
 * person looking at it had no way to tell "there is nothing here" from "Facebook would
 * not let us ask", and the answer was only recoverable by reading the terminal of a
 * process that had usually since restarted.
 *
 * One row per account per channel per run, holding what came back and what went wrong.
 * The provider's own error code and subcode are kept alongside the message because the
 * message is prose Meta rewrites at will, while the codes are what documentation and
 * support threads are indexed by.
 *
 * `trigger` separates the scheduler from a person pressing Sync now — the same failure
 * means different things depending on whether somebody was waiting for it, and a
 * scheduler failing hourly for a week should not be discovered by accident.
 */
export class CreateChannelSyncLogs1775528000000 implements MigrationInterface {
  name = 'CreateChannelSyncLogs1775528000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "channel_sync_logs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "social_account_id" uuid,
        "platform" character varying(40) NOT NULL,
        -- What was being synced: 'inbox', 'posts', 'analytics', 'followers'.
        "operation" character varying(24) NOT NULL,
        -- For inbox runs: 'comment', 'dm', 'review'. Null for everything else.
        "channel" character varying(24),
        "status" character varying(16) NOT NULL,
        -- Threads, messages or posts actually taken in — zero is a real answer, and
        -- distinguishing it from a failure is the point of the status column.
        "items" integer NOT NULL DEFAULT 0,
        "error_message" text,
        "error_code" character varying(40),
        "error_subcode" character varying(40),
        -- 'system' for the scheduler, 'user' when somebody pressed Sync now.
        "trigger" character varying(16) NOT NULL DEFAULT 'system',
        "triggered_by_user_id" uuid,
        "duration_ms" integer,
        CONSTRAINT "pk_channel_sync_logs" PRIMARY KEY ("id"),
        CONSTRAINT "fk_channel_sync_logs_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        -- The log outlives the connection it describes: "why did this stop working"
        -- is usually asked after somebody has already disconnected the account.
        CONSTRAINT "fk_channel_sync_logs_account" FOREIGN KEY ("social_account_id")
          REFERENCES "social_accounts"("id") ON DELETE SET NULL,
        CONSTRAINT "fk_channel_sync_logs_user" FOREIGN KEY ("triggered_by_user_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);

    // The two questions this table gets asked: "what happened in my organization
    // lately" and "what is wrong with this one account".
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_channel_sync_logs_org_time"
      ON "channel_sync_logs" ("organization_id", "created_at" DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_channel_sync_logs_account_time"
      ON "channel_sync_logs" ("social_account_id", "created_at" DESC)
    `);
    // Failures are what gets read; a partial index keeps that scan small however
    // many successful runs pile up behind it.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_channel_sync_logs_failures"
      ON "channel_sync_logs" ("organization_id", "created_at" DESC)
      WHERE "status" = 'failed'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "channel_sync_logs"`);
  }
}
