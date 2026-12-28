import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * How often a competitor refreshes, not just at what time.
 *
 * Daily is the wrong default for a lot of accounts: a Page that posts twice a month costs
 * the same to read every day as it does weekly, and returns the same rows. An interval
 * lets the schedule match how often the competitor actually posts, which is the main lever
 * a customer has over what tracking costs them.
 *
 * Existing schedules become interval 1, preserving exactly what they do today.
 */
export class AddCompetitorSyncInterval1775405000000 implements MigrationInterface {
  name = 'AddCompetitorSyncInterval1775405000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "competitor_accounts"
        ADD COLUMN "auto_sync_interval_days" integer NOT NULL DEFAULT 1
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "competitor_accounts"."auto_sync_interval_days" IS
        'Days between automatic runs: 1 daily, 2 every other day, 7 weekly. Counted from the last automatic run, not from a fixed calendar anchor.'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "competitor_accounts" DROP COLUMN "auto_sync_interval_days"`,
    );
  }
}
