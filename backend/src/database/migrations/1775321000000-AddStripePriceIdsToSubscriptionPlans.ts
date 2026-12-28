import { MigrationInterface, QueryRunner } from "typeorm";

export class AddStripePriceIdsToSubscriptionPlans1775321000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            ALTER TABLE "subscription_plans"
            ADD COLUMN IF NOT EXISTS "stripe_product_id" character varying(255),
            ADD COLUMN IF NOT EXISTS "stripe_price_monthly_id" character varying(255),
            ADD COLUMN IF NOT EXISTS "stripe_price_yearly_id" character varying(255)
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            ALTER TABLE "subscription_plans"
            DROP COLUMN IF EXISTS "stripe_price_yearly_id",
            DROP COLUMN IF EXISTS "stripe_price_monthly_id",
            DROP COLUMN IF EXISTS "stripe_product_id"
        `);
    }
}
