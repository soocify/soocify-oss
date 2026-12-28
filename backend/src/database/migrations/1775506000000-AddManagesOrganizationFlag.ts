import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Whether an account type has an organization to configure.
 *
 * A company or agency sets up a company profile — logo, website, timezone, the
 * name clients see. A creator's workspace is the creator, so the Organization
 * tab in Settings is asking them to describe a company that does not exist.
 * Expressed as a flag on the type, so the platform owner controls it like the
 * rest and no page has to test for 'creator' by name.
 */
export class AddManagesOrganizationFlag1775506000000 implements MigrationInterface {
  name = 'AddManagesOrganizationFlag1775506000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "account_types"
      ADD COLUMN IF NOT EXISTS "manages_organization" boolean NOT NULL DEFAULT true
    `);

    await queryRunner.query(`
      UPDATE "account_types" SET "manages_organization" = false WHERE "key" = 'creator'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "account_types" DROP COLUMN IF EXISTS "manages_organization"
    `);
  }
}
