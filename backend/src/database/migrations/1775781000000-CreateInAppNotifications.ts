import { MigrationInterface, QueryRunner } from 'typeorm';

/** The in-app notification centre: one row per person per notification. */
export class CreateInAppNotifications1775781000000 implements MigrationInterface {
  name = 'CreateInAppNotifications1775781000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "in_app_notifications" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "type" character varying(50) NOT NULL,
        "title" character varying(200) NOT NULL,
        "body" text,
        "link" character varying(500),
        "data" jsonb NOT NULL DEFAULT '{}',
        "read_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_in_app_notifications" PRIMARY KEY ("id"),
        CONSTRAINT "FK_in_app_notifications_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_in_app_notifications_org" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_in_app_notifications_inbox"
      ON "in_app_notifications" ("user_id", "organization_id", "created_at" DESC)
    `);
    // Unread counts are the hot query: keep them on a small partial index.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_in_app_notifications_unread"
      ON "in_app_notifications" ("user_id", "organization_id") WHERE "read_at" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "in_app_notifications"`);
  }
}
