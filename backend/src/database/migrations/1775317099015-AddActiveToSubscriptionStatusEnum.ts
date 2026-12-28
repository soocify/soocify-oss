import { MigrationInterface, QueryRunner } from "typeorm";

export class AddActiveToSubscriptionStatusEnum1775317099015 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        // Add 'active' value to subscriptions_status_enum
        await queryRunner.query(`ALTER TYPE "public"."subscriptions_status_enum" ADD VALUE IF NOT EXISTS 'active'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // PostgreSQL doesn't support removing values from enums easily
        // This would require recreating the enum type
    }

}
