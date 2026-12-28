import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Templates that say what a kind of post looks like.
 *
 * Generated images had a voice but no appearance: the brand profile covered
 * tone, and the image prompt was left with two hex colours that, in practice,
 * no organization had ever filled in. Every image was therefore a fresh guess.
 */
export class CreateAiPostTemplates1775650000000 implements MigrationInterface {
  name = 'CreateAiPostTemplates1775650000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ai_post_templates" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "name" character varying(120) NOT NULL,
        "description" text,
        "visual_style" character varying(32) NOT NULL DEFAULT 'photographic',
        "composition" text,
        "mood" text,
        "palette_mode" character varying(16) NOT NULL DEFAULT 'accent',
        "palette" jsonb NOT NULL DEFAULT '[]',
        "subject_guidance" text,
        "negative_prompt" text,
        "allow_text" boolean NOT NULL DEFAULT false,
        "text_guidance" text,
        "size" character varying(20) NOT NULL DEFAULT '1024x1024',
        "reference_image_urls" jsonb NOT NULL DEFAULT '[]',
        "caption_template" text,
        "hashtags" jsonb NOT NULL DEFAULT '[]',
        "cta_override" character varying(200),
        "is_default" boolean NOT NULL DEFAULT false,
        CONSTRAINT "PK_ai_post_templates" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ai_post_templates_org" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_ai_post_templates_org"
        ON "ai_post_templates" ("organization_id")
    `);

    // At most one default per organization, enforced here rather than in code:
    // two defaults is a state no request should be able to create, whichever
    // path writes the row.
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_ai_post_templates_one_default"
        ON "ai_post_templates" ("organization_id") WHERE "is_default" = true
    `);

    // Which template produced a generation, so a result can be traced back to
    // the recipe that shaped it.
    await queryRunner.query(`
      ALTER TABLE "ai_generations"
        ADD COLUMN IF NOT EXISTS "template_id" uuid
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "ai_generations" DROP COLUMN IF EXISTS "template_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_ai_post_templates_one_default"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_ai_post_templates_org"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "ai_post_templates"`);
  }
}
