import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lets a hired creator tag a post with the engagement it is for, so the company
 * can see what was made under a job. Nullable: nearly every post has no engagement,
 * and deleting an engagement must not delete the post.
 */
export class AddEngagementIdToPosts1775770000000 implements MigrationInterface {
  name = 'AddEngagementIdToPosts1775770000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "engagement_id" uuid`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_posts_engagement" ON "posts" ("engagement_id") WHERE "engagement_id" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_posts_engagement"`);
    await queryRunner.query(`ALTER TABLE "posts" DROP COLUMN IF EXISTS "engagement_id"`);
  }
}
