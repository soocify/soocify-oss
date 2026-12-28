import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Request counts per organization, per day, per route.
 *
 * One row per (day, organization, source, API key, method, route) rather than
 * one per request, so a busy organization adds a few hundred rows a day, not
 * millions. Source is 'app' (signed-in users) or 'api_key' (the public API).
 */
export class CreateApiUsageDaily1775774000000 implements MigrationInterface {
  name = 'CreateApiUsageDaily1775774000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "api_usage_daily" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "day" date NOT NULL,
        "organization_id" uuid NOT NULL,
        "source" character varying(10) NOT NULL,
        "api_key_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
        "method" character varying(8) NOT NULL,
        "route" character varying(200) NOT NULL,
        "request_count" integer NOT NULL DEFAULT 0,
        "error_count" integer NOT NULL DEFAULT 0,
        "total_duration_ms" bigint NOT NULL DEFAULT 0,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_api_usage_daily" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_api_usage_daily_bucket" UNIQUE ("day", "organization_id", "source", "api_key_id", "method", "route")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_api_usage_daily_org_day" ON "api_usage_daily" ("organization_id", "day")`,
    );
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "idx_api_usage_daily_day" ON "api_usage_daily" ("day")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "api_usage_daily"`);
  }
}
