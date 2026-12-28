import { MigrationInterface, QueryRunner } from 'typeorm';

/** Ad spend limits per workspace, and the log of every ad action taken through Soocify. */
export class CreateAdsSettingsAndActions1775777000000 implements MigrationInterface {
  name = 'CreateAdsSettingsAndActions1775777000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ads_settings" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "currency" character varying(3),
        "daily_limit" numeric(14,2),
        "monthly_limit" numeric(14,2),
        "max_campaign_daily_budget" numeric(14,2),
        "ai_may_launch" boolean NOT NULL DEFAULT true,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ads_settings" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_ads_settings_organization" UNIQUE ("organization_id"),
        CONSTRAINT "FK_ads_settings_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ad_actions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "platform" character varying(20) NOT NULL,
        "action" character varying(40) NOT NULL,
        "ad_account_id" character varying(64),
        "object_id" character varying(64),
        "amount" numeric(14,2),
        "currency" character varying(3),
        "actor_type" character varying(10) NOT NULL,
        "actor_id" uuid,
        "actor_label" character varying(160),
        "outcome" character varying(10) NOT NULL,
        "message" text,
        "detail" jsonb,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ad_actions" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ad_actions_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_ad_actions_org_created" ON "ad_actions" ("organization_id", "created_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "ad_actions"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "ads_settings"`);
  }
}
