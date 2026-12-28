import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Moves account types out of the Postgres enums and into a table the platform
 * owner manages.
 *
 * `organizations.account_type` and `subscription_plans.account_type` keep the
 * same string values, so nothing that reads them has to change — they just
 * stop being constrained to a compiled-in list.
 */
export class CreateAccountTypes1775502000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "account_types" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "key" character varying(50) NOT NULL,
        "label" character varying(100) NOT NULL,
        "description" text,
        "is_active" boolean NOT NULL DEFAULT true,
        "is_system" boolean NOT NULL DEFAULT false,
        "is_selectable_on_signup" boolean NOT NULL DEFAULT true,
        "requires_approval" boolean NOT NULL DEFAULT false,
        "allows_clients" boolean NOT NULL DEFAULT false,
        "default_plan_slug" character varying(100),
        "default_max_clients" integer NOT NULL DEFAULT 0,
        "sort_order" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_account_types" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_account_types_key" UNIQUE ("key")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_account_types_active" ON "account_types" ("is_active")
    `);

    // The types the product already reasons about. Only 'creator' is new, and
    // it is the one that has to be reviewed before it can publish.
    await queryRunner.query(`
      INSERT INTO "account_types"
        ("key", "label", "description", "is_system", "is_selectable_on_signup", "requires_approval", "allows_clients", "default_plan_slug", "default_max_clients", "sort_order")
      VALUES
        ('company', 'Company', 'A single brand managing its own social presence.', true, true, false, false, 'company-starter', 0, 1),
        ('agency', 'Agency', 'Manages social accounts on behalf of multiple clients.', true, true, false, true, 'agency-starter', 5, 2),
        ('creator', 'Creator', 'An individual creator posting from their own accounts. Free, and reviewed before publishing.', false, true, true, false, 'creator-free', 0, 3),
        ('client', 'Client', 'A client workspace created by an agency.', true, false, false, false, NULL, 0, 4),
        ('platform', 'Platform', 'The platform operator.', true, false, false, false, NULL, 0, 5)
      ON CONFLICT ("key") DO NOTHING
    `);

    // Enum columns become plain text so new types need no migration.
    await queryRunner.query(`ALTER TABLE "organizations" ALTER COLUMN "account_type" DROP DEFAULT`);
    await queryRunner.query(`
      ALTER TABLE "organizations"
      ALTER COLUMN "account_type" TYPE character varying(50) USING "account_type"::text
    `);
    await queryRunner.query(`ALTER TABLE "organizations" ALTER COLUMN "account_type" SET DEFAULT 'company'`);

    await queryRunner.query(`ALTER TABLE "subscription_plans" ALTER COLUMN "account_type" DROP DEFAULT`);
    await queryRunner.query(`
      ALTER TABLE "subscription_plans"
      ALTER COLUMN "account_type" TYPE character varying(50) USING "account_type"::text
    `);
    await queryRunner.query(`ALTER TABLE "subscription_plans" ALTER COLUMN "account_type" SET DEFAULT 'company'`);

    await queryRunner.query(`DROP TYPE IF EXISTS "public"."organizations_account_type_enum"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."subscription_plans_account_type_enum"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "public"."organizations_account_type_enum" AS ENUM('company', 'agency', 'client', 'platform')
    `);
    await queryRunner.query(`
      CREATE TYPE "public"."subscription_plans_account_type_enum" AS ENUM('company', 'agency', 'client', 'platform')
    `);

    // Anything created under a type the enum never had falls back to 'company'.
    await queryRunner.query(`
      UPDATE "organizations" SET "account_type" = 'company'
      WHERE "account_type" NOT IN ('company', 'agency', 'client', 'platform')
    `);
    await queryRunner.query(`
      DELETE FROM "subscription_plans"
      WHERE "account_type" NOT IN ('company', 'agency', 'client', 'platform')
    `);

    await queryRunner.query(`ALTER TABLE "organizations" ALTER COLUMN "account_type" DROP DEFAULT`);
    await queryRunner.query(`
      ALTER TABLE "organizations"
      ALTER COLUMN "account_type" TYPE "public"."organizations_account_type_enum"
      USING "account_type"::"public"."organizations_account_type_enum"
    `);
    await queryRunner.query(`ALTER TABLE "organizations" ALTER COLUMN "account_type" SET DEFAULT 'company'`);

    await queryRunner.query(`ALTER TABLE "subscription_plans" ALTER COLUMN "account_type" DROP DEFAULT`);
    await queryRunner.query(`
      ALTER TABLE "subscription_plans"
      ALTER COLUMN "account_type" TYPE "public"."subscription_plans_account_type_enum"
      USING "account_type"::"public"."subscription_plans_account_type_enum"
    `);
    await queryRunner.query(`ALTER TABLE "subscription_plans" ALTER COLUMN "account_type" SET DEFAULT 'company'`);

    await queryRunner.query(`DROP INDEX IF EXISTS "public"."idx_account_types_active"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "account_types"`);
  }
}
