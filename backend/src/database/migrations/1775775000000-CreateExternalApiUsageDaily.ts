import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Calls Soocify makes to paid outside APIs (X first), per organization, day,
 * category and endpoint, with how many items each returned: X bills reads by
 * the post, so a request count alone would understate the cost.
 * Calls that could not be tied to an organization use the all-zero id.
 */
export class CreateExternalApiUsageDaily1775775000000 implements MigrationInterface {
  name = 'CreateExternalApiUsageDaily1775775000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "external_api_usage_daily" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "day" date NOT NULL,
        "provider" character varying(20) NOT NULL,
        "organization_id" uuid NOT NULL,
        "category" character varying(30) NOT NULL,
        "method" character varying(8) NOT NULL,
        "endpoint" character varying(200) NOT NULL,
        "request_count" integer NOT NULL DEFAULT 0,
        "error_count" integer NOT NULL DEFAULT 0,
        "rate_limited_count" integer NOT NULL DEFAULT 0,
        "resource_count" integer NOT NULL DEFAULT 0,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_external_api_usage_daily" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_external_api_usage_daily_bucket"
          UNIQUE ("day", "provider", "organization_id", "category", "method", "endpoint")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_external_api_usage_provider_day" ON "external_api_usage_daily" ("provider", "day")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_external_api_usage_org_day" ON "external_api_usage_daily" ("organization_id", "day")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "external_api_usage_daily"`);
  }
}
