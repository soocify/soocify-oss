import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-organization settings, starting with the approval workflow rules:
 * whether scheduling requires approval, and what happens to a post still
 * awaiting approval once its scheduled time has passed.
 */
export class AddOrganizationSettings1775400000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "organizations"
      ADD COLUMN IF NOT EXISTS "settings" jsonb NOT NULL DEFAULT '{}'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "organizations" DROP COLUMN IF EXISTS "settings"
    `);
  }
}
