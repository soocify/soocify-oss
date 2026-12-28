import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Every notification email, whether it went out or not.
 *
 * Reminders had no record at all: the only evidence a plan reminder was sent was two
 * columns on the plan row saying "yes, at some point". That cannot answer the question
 * people actually ask — "I never got the email, was one sent?" — and it cannot survive
 * a recurring plan, where the same row is due again next week and its flags are already
 * set from last time.
 *
 * A failed send is a row too. Without one, a mail provider that rejects an address
 * looks exactly like a reminder that was never due, and nothing retries.
 */
export class CreateNotificationLogs1775529000000 implements MigrationInterface {
  name = 'CreateNotificationLogs1775529000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "notification_logs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid,
        "user_id" uuid,
        "recipient" character varying(320) NOT NULL,
        -- 'content_plan_day_before', 'content_plan_two_hour', and whatever comes next.
        "type" character varying(64) NOT NULL,
        "subject" character varying(500),
        -- What the notification is about: 'content_plan', 'post', 'invitation'.
        "related_type" character varying(40),
        "related_id" uuid,
        -- Which occurrence of a repeating thing. A weekly plan is one row in
        -- content_plans and many separate reminders, and only this column tells
        -- next Monday's reminder apart from last Monday's.
        "occurrence_at" TIMESTAMP WITH TIME ZONE,
        "status" character varying(16) NOT NULL,
        "attempts" integer NOT NULL DEFAULT 1,
        "error_message" text,
        "sent_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "pk_notification_logs" PRIMARY KEY ("id"),
        CONSTRAINT "fk_notification_logs_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_notification_logs_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);

    // One successful send per notification per occurrence. The uniqueness is the
    // mechanism, not just a check: the hourly sweep can run twice, or overlap itself,
    // and this is what stops somebody getting the same reminder twice.
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "idx_notification_logs_once"
      ON "notification_logs" ("type", "related_id", "occurrence_at", "recipient")
      WHERE "status" = 'sent'
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_notification_logs_org_time"
      ON "notification_logs" ("organization_id", "created_at" DESC)
    `);
    // Failures are what the retry sweep reads.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_notification_logs_failed"
      ON "notification_logs" ("created_at" DESC)
      WHERE "status" = 'failed'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "notification_logs"`);
  }
}
