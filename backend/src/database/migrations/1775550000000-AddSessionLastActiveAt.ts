import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * When a session was last actually used.
 *
 * The devices list showed `updated_at` as "last active", but that column only
 * moves when the refresh token rotates, so every device reported its login time
 * as its most recent activity. The index on `expires_at` is for the nightly
 * prune, which had no supporting index because nothing swept the table before.
 */
export class AddSessionLastActiveAt1775550000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            ALTER TABLE "user_sessions" ADD COLUMN IF NOT EXISTS "last_active_at" TIMESTAMP WITH TIME ZONE
        `);
        // Existing rows have no better answer than the last time they were touched.
        await queryRunner.query(`
            UPDATE "user_sessions" SET "last_active_at" = "updated_at" WHERE "last_active_at" IS NULL
        `);
        await queryRunner.query(`
            CREATE INDEX IF NOT EXISTS "idx_user_sessions_expires_at" ON "user_sessions" ("expires_at")
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX IF EXISTS "idx_user_sessions_expires_at"`);
        await queryRunner.query(`ALTER TABLE "user_sessions" DROP COLUMN IF EXISTS "last_active_at"`);
    }
}
