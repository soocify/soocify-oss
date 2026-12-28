import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Make the Company Free plan active so it appears on the public pricing page
 * under "For Companies" alongside Starter, Growth, and Scale.
 */
export class ActivateCompanyFreePlan1775722000000 implements MigrationInterface {
  name = 'ActivateCompanyFreePlan1775722000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "subscription_plans"
      SET "is_active" = true
      WHERE "slug" = 'company-free'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "subscription_plans"
      SET "is_active" = false
      WHERE "slug" = 'company-free'
    `);
  }
}
