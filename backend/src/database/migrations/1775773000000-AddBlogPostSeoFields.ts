import { MigrationInterface, QueryRunner } from 'typeorm';

/** Search title, meta description and a no-index switch for blog posts. */
export class AddBlogPostSeoFields1775773000000 implements MigrationInterface {
  name = 'AddBlogPostSeoFields1775773000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "blog_posts"
        ADD COLUMN IF NOT EXISTS "seo_title" character varying(200),
        ADD COLUMN IF NOT EXISTS "seo_description" character varying(320),
        ADD COLUMN IF NOT EXISTS "no_index" boolean NOT NULL DEFAULT false
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "blog_posts"
        DROP COLUMN IF EXISTS "no_index",
        DROP COLUMN IF EXISTS "seo_description",
        DROP COLUMN IF EXISTS "seo_title"
    `);
  }
}
