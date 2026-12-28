import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Device tokens, so the platform can send a push notification.
 *
 * `NotificationType.PUSH` has been in the enum since the beginning with nothing
 * behind it. This is the table that makes it real: one row per installation of
 * the app, because somebody with a phone and a tablet expects the alert on both,
 * and signing out of one must not silence the other.
 *
 * The token is unique rather than the (user, device) pair, because the token is
 * the only identifier the client actually has — the platform rotates it, and a
 * reinstall produces a new one. Keying on it means re-registering after a
 * reinstall moves the row to the current user instead of leaving a stale one that
 * would push somebody else's notifications to this phone.
 */
export class CreateDeviceTokens1775680000000 implements MigrationInterface {
  name = 'CreateDeviceTokens1775680000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "device_tokens" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "user_id" uuid NOT NULL,
        "organization_id" uuid,
        "token" text NOT NULL,
        "platform" character varying(16) NOT NULL,
        "app_version" character varying(32),
        "device_name" character varying(120),
        "failure_count" integer NOT NULL DEFAULT 0,
        "last_seen_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "pk_device_tokens" PRIMARY KEY ("id"),
        CONSTRAINT "fk_device_tokens_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_device_tokens_user" ON "device_tokens" ("user_id")`,
    );
    // Unique, so registering the same token twice updates one row rather than
    // delivering the same notification to the same phone twice.
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "idx_device_tokens_token" ON "device_tokens" ("token")`,
    );
    // What the weekly prune scans.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_device_tokens_last_seen" ON "device_tokens" ("last_seen_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "device_tokens"`);
  }
}
