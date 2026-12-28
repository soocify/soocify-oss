import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Remember when a platform refuses an account's login, so the app can say "reconnect"
 * and the automatic jobs stop retrying it every few minutes.
 */
export class AddNeedsReconnectToSocialAccounts1775763000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "social_accounts" ADD COLUMN IF NOT EXISTS "needs_reconnect" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`ALTER TABLE "social_accounts" ADD COLUMN IF NOT EXISTS "reconnect_reason" text`);
        await queryRunner.query(`ALTER TABLE "social_accounts" ADD COLUMN IF NOT EXISTS "reconnect_since" TIMESTAMP WITH TIME ZONE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "social_accounts" DROP COLUMN IF EXISTS "reconnect_since"`);
        await queryRunner.query(`ALTER TABLE "social_accounts" DROP COLUMN IF EXISTS "reconnect_reason"`);
        await queryRunner.query(`ALTER TABLE "social_accounts" DROP COLUMN IF EXISTS "needs_reconnect"`);
    }

}
