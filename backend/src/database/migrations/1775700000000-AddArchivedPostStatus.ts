import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds 'archived' to posts.status.
 *
 * Deleting a post used to only deactivate its schedule rows, never touching
 * the post itself — a non-draft post "deleted" from the UI stayed in the
 * database forever with its original status. Archiving is the real delete for
 * anything that has already left draft (it has history worth keeping); a
 * draft, having none, is hard-deleted instead and never needs this value.
 *
 * Uses the rename-recreate-cast pattern (see FixPostPlatformPublishStatusEnum)
 * rather than ALTER TYPE ... ADD VALUE, which Postgres will not run inside the
 * transaction TypeORM wraps each migration in.
 */
export class AddArchivedPostStatus1775700000000 implements MigrationInterface {
  name = 'AddArchivedPostStatus1775700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "posts" ALTER COLUMN "status" DROP DEFAULT`);
    await queryRunner.query(`ALTER TYPE "public"."posts_status_enum" RENAME TO "posts_status_enum_old"`);
    await queryRunner.query(`
      CREATE TYPE "public"."posts_status_enum" AS ENUM(
        'draft', 'pending_approval', 'approved', 'rejected', 'scheduled',
        'published', 'failed', 'partially_published', 'archived'
      )
    `);
    await queryRunner.query(`
      ALTER TABLE "posts" ALTER COLUMN "status" TYPE "public"."posts_status_enum"
      USING "status"::text::"public"."posts_status_enum"
    `);
    await queryRunner.query(`ALTER TABLE "posts" ALTER COLUMN "status" SET DEFAULT 'draft'`);
    await queryRunner.query(`DROP TYPE "public"."posts_status_enum_old"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "posts" ALTER COLUMN "status" DROP DEFAULT`);
    await queryRunner.query(`ALTER TYPE "public"."posts_status_enum" RENAME TO "posts_status_enum_old"`);
    await queryRunner.query(`
      CREATE TYPE "public"."posts_status_enum" AS ENUM(
        'draft', 'pending_approval', 'approved', 'rejected', 'scheduled',
        'published', 'failed', 'partially_published'
      )
    `);
    await queryRunner.query(`
      ALTER TABLE "posts" ALTER COLUMN "status" TYPE "public"."posts_status_enum"
      USING "status"::text::"public"."posts_status_enum"
    `);
    await queryRunner.query(`ALTER TABLE "posts" ALTER COLUMN "status" SET DEFAULT 'draft'`);
    await queryRunner.query(`DROP TYPE "public"."posts_status_enum_old"`);
  }
}
