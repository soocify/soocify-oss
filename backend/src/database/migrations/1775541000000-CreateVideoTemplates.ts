import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Saved editor presets.
 *
 * Settings live in jsonb rather than in columns: the editor gains controls
 * regularly, and a template is a snapshot of what it offered when it was saved.
 * A column per control would mean a migration per control, and nothing ever
 * queries inside a template — it is fetched by id and applied whole.
 */
export class CreateVideoTemplates1775541000000 implements MigrationInterface {
  name = 'CreateVideoTemplates1775541000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "video_templates" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "name" character varying(120) NOT NULL,
        "client_id" uuid,
        "settings" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "preview_url" text,
        "created_by" uuid,
        CONSTRAINT "PK_video_templates" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_video_templates_org"
        ON "video_templates" ("organization_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "video_templates"`);
  }
}
