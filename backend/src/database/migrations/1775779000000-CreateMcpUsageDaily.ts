import { MigrationInterface, QueryRunner } from 'typeorm';

/** MCP tool calls per organization, day, API key and tool: what AI assistants do in Soocify. */
export class CreateMcpUsageDaily1775779000000 implements MigrationInterface {
  name = 'CreateMcpUsageDaily1775779000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "mcp_usage_daily" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "day" date NOT NULL,
        "organization_id" uuid NOT NULL,
        "api_key_id" uuid NOT NULL,
        "client" character varying(80) NOT NULL,
        "tool" character varying(80) NOT NULL,
        "call_count" integer NOT NULL DEFAULT 0,
        "error_count" integer NOT NULL DEFAULT 0,
        "total_duration_ms" bigint NOT NULL DEFAULT 0,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_mcp_usage_daily" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_mcp_usage_daily_bucket" UNIQUE ("day", "organization_id", "api_key_id", "tool")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_mcp_usage_daily_org_day" ON "mcp_usage_daily" ("organization_id", "day")`,
    );
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "idx_mcp_usage_daily_day" ON "mcp_usage_daily" ("day")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "mcp_usage_daily"`);
  }
}
