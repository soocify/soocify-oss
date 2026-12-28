import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Where a brief is for, and where a creator is.
 *
 * A brief without a country cannot say whether it needs somebody who can walk
 * into the shop or somebody whose audience sits in that market — which is the
 * first thing both sides ask.
 */
export class AddMarketplaceCountry1775534000000 implements MigrationInterface {
  name = 'AddMarketplaceCountry1775534000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "briefs" ADD COLUMN IF NOT EXISTS "country" character varying(2)`);
    await queryRunner.query(`ALTER TABLE "briefs" ADD COLUMN IF NOT EXISTS "location" character varying(120)`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_briefs_country" ON "briefs" ("country")`,
    );

    await queryRunner.query(`ALTER TABLE "creator_profiles" ADD COLUMN IF NOT EXISTS "country" character varying(2)`);
    await queryRunner.query(`ALTER TABLE "creator_profiles" ADD COLUMN IF NOT EXISTS "city" character varying(120)`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_creator_profiles_country" ON "creator_profiles" ("country")`,
    );

    // A creator's country is already known from the organization that signed
    // them up, so the profile starts filled in rather than empty.
    await queryRunner.query(`
      UPDATE "creator_profiles" p
         SET "country" = o."country"
        FROM "organizations" o
       WHERE o."id" = p."organization_id"
         AND p."country" IS NULL
         AND o."country" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_creator_profiles_country"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_briefs_country"`);
    await queryRunner.query(`ALTER TABLE "creator_profiles" DROP COLUMN IF EXISTS "city"`);
    await queryRunner.query(`ALTER TABLE "creator_profiles" DROP COLUMN IF EXISTS "country"`);
    await queryRunner.query(`ALTER TABLE "briefs" DROP COLUMN IF EXISTS "location"`);
    await queryRunner.query(`ALTER TABLE "briefs" DROP COLUMN IF EXISTS "country"`);
  }
}
