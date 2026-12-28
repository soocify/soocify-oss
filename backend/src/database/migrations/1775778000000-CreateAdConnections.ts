import { MigrationInterface, QueryRunner } from 'typeorm';

/** Sign-ins to ad platforms beyond Meta: Google Ads, TikTok, LinkedIn, Pinterest, Snapchat. */
export class CreateAdConnections1775778000000 implements MigrationInterface {
  name = 'CreateAdConnections1775778000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ad_connections" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "platform" character varying(20) NOT NULL,
        "access_token" text NOT NULL,
        "refresh_token" text,
        "token_expires_at" TIMESTAMP WITH TIME ZONE,
        "label" character varying(160),
        "metadata" jsonb NOT NULL DEFAULT '{}',
        "connected_by_id" uuid,
        "is_active" boolean NOT NULL DEFAULT true,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_ad_connections" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ad_connections_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "idx_ad_connections_org_platform" ON "ad_connections" ("organization_id", "platform")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "ad_connections"`);
  }
}
