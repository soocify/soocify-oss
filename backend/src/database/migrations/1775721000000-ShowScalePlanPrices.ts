import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Show the concrete monthly/yearly prices on Scale and Agency Scale instead of
 * hiding them behind "Custom".
 */
export class ShowScalePlanPrices1775721000000 implements MigrationInterface {
  name = 'ShowScalePlanPrices1775721000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "subscription_plans"
      SET "is_custom_price" = false
      WHERE "slug" IN ('company-enterprise', 'agency-enterprise')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "subscription_plans"
      SET "is_custom_price" = true
      WHERE "slug" IN ('company-enterprise', 'agency-enterprise')
    `);
  }
}
