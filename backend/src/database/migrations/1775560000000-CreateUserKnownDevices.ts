import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Devices each account has signed in from, so a login from a new one can be
 * flagged to the person it belongs to.
 *
 * Separate from `user_sessions` because sessions expire and are pruned; a
 * device someone uses every fortnight would otherwise look new every time.
 *
 * Existing accounts are not backfilled. Every device is therefore unseen the
 * first time it appears after this ships, which would mean emailing the entire
 * user base about machines they have always used — so the service records the
 * first device it sees for an account silently and only alerts from the second
 * onwards.
 */
export class CreateUserKnownDevices1775560000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "user_known_devices" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "user_id" uuid NOT NULL,
                "signature" varchar(64) NOT NULL,
                "browser" varchar(100),
                "os" varchar(100),
                "device_type" varchar(40),
                "last_ip_address" inet,
                "last_location" varchar(200),
                "first_seen_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "last_seen_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "alert_sent" boolean NOT NULL DEFAULT false,
                CONSTRAINT "PK_user_known_devices" PRIMARY KEY ("id"),
                CONSTRAINT "uq_user_known_devices_user_signature" UNIQUE ("user_id", "signature"),
                CONSTRAINT "FK_user_known_devices_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
            )
        `);
        await queryRunner.query(`
            CREATE INDEX IF NOT EXISTS "idx_user_known_devices_user" ON "user_known_devices" ("user_id")
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX IF EXISTS "idx_user_known_devices_user"`);
        await queryRunner.query(`DROP TABLE IF EXISTS "user_known_devices"`);
    }
}
