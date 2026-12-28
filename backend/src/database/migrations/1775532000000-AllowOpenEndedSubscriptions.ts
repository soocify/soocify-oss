import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A plan with no trial and no billing period — the free tiers — has no date on
 * which it ends. Registration already intended that (it passes no
 * currentPeriodEnd) but the column was NOT NULL, so signing up on a free plan
 * failed with "null value in column current_period_end". Everything that reads
 * the column already treats a missing date as "does not lapse".
 */
export class AllowOpenEndedSubscriptions1775532000000 implements MigrationInterface {
  name = 'AllowOpenEndedSubscriptions1775532000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "subscriptions" ALTER COLUMN "current_period_end" DROP NOT NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "subscriptions" SET "current_period_end" = "current_period_start" WHERE "current_period_end" IS NULL`,
    );
    await queryRunner.query(`ALTER TABLE "subscriptions" ALTER COLUMN "current_period_end" SET NOT NULL`);
  }
}
