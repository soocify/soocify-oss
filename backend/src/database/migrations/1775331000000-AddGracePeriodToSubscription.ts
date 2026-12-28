import { MigrationInterface, QueryRunner } from "typeorm";

export class AddGracePeriodToSubscription1775331000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "grace_period_ends_at" TIMESTAMP WITH TIME ZONE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "subscriptions" DROP COLUMN IF EXISTS "grace_period_ends_at"`);
    }

}
