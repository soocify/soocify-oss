import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The post_platforms.publish_status enum was created with PostStatus values
 * (draft, pending_approval, ...) instead of the PublishStatus values the entity
 * uses (pending, publishing, published, failed), causing:
 *   invalid input value for enum post_platforms_publish_status_enum: "pending"
 * Recreate the type with the correct values. Safe: the column is nullable and
 * currently has no non-null data.
 */
export class FixPostPlatformPublishStatusEnum1775336000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "post_platforms" ALTER COLUMN "publish_status" DROP DEFAULT`);
        await queryRunner.query(`ALTER TYPE "public"."post_platforms_publish_status_enum" RENAME TO "post_platforms_publish_status_enum_old"`);
        await queryRunner.query(`CREATE TYPE "public"."post_platforms_publish_status_enum" AS ENUM('pending', 'publishing', 'published', 'failed')`);
        await queryRunner.query(`ALTER TABLE "post_platforms" ALTER COLUMN "publish_status" TYPE "public"."post_platforms_publish_status_enum" USING "publish_status"::text::"public"."post_platforms_publish_status_enum"`);
        await queryRunner.query(`DROP TYPE "public"."post_platforms_publish_status_enum_old"`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TYPE "public"."post_platforms_publish_status_enum" RENAME TO "post_platforms_publish_status_enum_old"`);
        await queryRunner.query(`CREATE TYPE "public"."post_platforms_publish_status_enum" AS ENUM('draft', 'pending_approval', 'approved', 'rejected', 'scheduled', 'published', 'failed')`);
        await queryRunner.query(`ALTER TABLE "post_platforms" ALTER COLUMN "publish_status" TYPE "public"."post_platforms_publish_status_enum" USING "publish_status"::text::"public"."post_platforms_publish_status_enum"`);
        await queryRunner.query(`DROP TYPE "public"."post_platforms_publish_status_enum_old"`);
    }

}
