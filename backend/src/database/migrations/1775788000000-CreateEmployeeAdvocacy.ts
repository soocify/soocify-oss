import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Employee advocacy: team members link their own LinkedIn profile, admins send
 * company-page posts out for sharing, and each person reshares with their own click.
 */
export class CreateEmployeeAdvocacy1775788000000 implements MigrationInterface {
  name = 'CreateEmployeeAdvocacy1775788000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "advocacy_advocates" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "social_account_id" uuid NOT NULL REFERENCES "social_accounts"("id") ON DELETE CASCADE,
        "status" varchar(20) NOT NULL DEFAULT 'pending',
        "approved_by_id" uuid NULL,
        CONSTRAINT "PK_advocacy_advocates" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_advocacy_advocates_user" UNIQUE ("organization_id", "user_id"),
        CONSTRAINT "UQ_advocacy_advocates_account" UNIQUE ("social_account_id")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "advocacy_requests" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
        "created_by_id" uuid NULL,
        "source_post_id" uuid NULL REFERENCES "posts"("id") ON DELETE SET NULL,
        "source_account_id" uuid NULL REFERENCES "social_accounts"("id") ON DELETE SET NULL,
        "source_urn" varchar(120) NOT NULL,
        "source_url" varchar(500) NULL,
        "source_text" text NULL,
        "suggested_comment" text NULL,
        "note" text NULL,
        "status" varchar(20) NOT NULL DEFAULT 'open',
        "closes_at" timestamptz NULL,
        CONSTRAINT "PK_advocacy_requests" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_advocacy_requests_org" ON "advocacy_requests" ("organization_id", "created_at")`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "advocacy_shares" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
        "request_id" uuid NOT NULL REFERENCES "advocacy_requests"("id") ON DELETE CASCADE,
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "social_account_id" uuid NULL REFERENCES "social_accounts"("id") ON DELETE SET NULL,
        "status" varchar(20) NOT NULL,
        "comment" text NULL,
        "platform_post_id" varchar(120) NULL,
        "post_url" varchar(500) NULL,
        "error" text NULL,
        "shared_at" timestamptz NULL,
        CONSTRAINT "PK_advocacy_shares" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_advocacy_shares_request_user" UNIQUE ("request_id", "user_id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_advocacy_shares_org_user" ON "advocacy_shares" ("organization_id", "user_id", "shared_at")`,
    );
    await queryRunner.query(`
      INSERT INTO "sidebar_items" ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider", "allowed_account_types", "required_permission")
      SELECT 'Advocacy', '/advocacy', 'Campaign', 23, true, false,
             '["platform", "company", "agency"]'::jsonb, 'posts:read'
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/advocacy')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/advocacy'`);
    await queryRunner.query(`DROP TABLE IF EXISTS "advocacy_shares"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "advocacy_requests"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "advocacy_advocates"`);
  }
}
