import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddClientIdToAiContentProfiles1775768000000 implements MigrationInterface {
  name = 'AddClientIdToAiContentProfiles1775768000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "ai_content_profiles"
      ADD COLUMN IF NOT EXISTS "client_id" uuid
    `);

    // Drop the old single-profile-per-organization unique constraint so an
    // agency can keep one brand profile per client as well as its own default.
    await queryRunner.query(`
      DO $$
      DECLARE
        constraint_name text;
      BEGIN
        SELECT conname INTO constraint_name
        FROM pg_constraint
        WHERE conrelid = 'ai_content_profiles'::regclass
          AND contype = 'u'
          AND array_length(conkey, 1) = 1
          AND conkey[1] = (
            SELECT attnum
            FROM pg_attribute
            WHERE attrelid = 'ai_content_profiles'::regclass
              AND attname = 'organization_id'
          );

        IF constraint_name IS NOT NULL THEN
          EXECUTE format('ALTER TABLE "ai_content_profiles" DROP CONSTRAINT %I', constraint_name);
        END IF;
      END $$;
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_ai_content_profiles_org_default"
      ON "ai_content_profiles" ("organization_id")
      WHERE "client_id" IS NULL
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_ai_content_profiles_org_client"
      ON "ai_content_profiles" ("organization_id", "client_id")
      WHERE "client_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_ai_content_profiles_org_client"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_ai_content_profiles_org_default"`);
    await queryRunner.query(`DELETE FROM "ai_content_profiles" WHERE "client_id" IS NOT NULL`);
    await queryRunner.query(`ALTER TABLE "ai_content_profiles" DROP COLUMN IF EXISTS "client_id"`);
    await queryRunner.query(`
      ALTER TABLE "ai_content_profiles"
      ADD CONSTRAINT "UQ_ai_content_profiles_organization_id" UNIQUE ("organization_id")
    `);
  }
}
