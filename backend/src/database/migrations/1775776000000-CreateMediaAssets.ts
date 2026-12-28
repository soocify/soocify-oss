import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Every file an organization stores, so storage counts uploads that no post
 * uses yet, and the orphan sweep leaves them alone.
 */
export class CreateMediaAssets1775776000000 implements MigrationInterface {
  name = 'CreateMediaAssets1775776000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "media_assets" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "organization_id" uuid NOT NULL,
        "storage_key" character varying(512) NOT NULL,
        "url" text NOT NULL,
        "size_bytes" bigint NOT NULL DEFAULT 0,
        "mime_type" character varying(120),
        "source" character varying(30) NOT NULL DEFAULT 'upload',
        "created_by_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_media_assets" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_media_assets_storage_key" UNIQUE ("storage_key"),
        CONSTRAINT "FK_media_assets_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_media_assets_organization" ON "media_assets" ("organization_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "media_assets"`);
  }
}
