import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Give a category a default set of hashtags.
 *
 * Categories, hashtag sets and the feed importer were three features that did not meet:
 * an imported item became a post in a category, on that category's schedule, aimed at
 * the right accounts — and published with no hashtags at all, because a hashtag set was
 * only ever something to copy by hand in the composer. On Instagram and TikTok that is
 * most of the reach given away.
 *
 * The set hangs off the category rather than the feed because a category already means
 * "this kind of post", and its tags are a property of that kind. Put here it covers both
 * ways a post is made — imported and written — instead of only imports.
 *
 * ON DELETE SET NULL: deleting a hashtag set must not take the category, and its posts,
 * with it. The category simply stops suggesting tags.
 */
export class CategoryDefaultHashtags1775520100000 implements MigrationInterface {
  name = 'CategoryDefaultHashtags1775520100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "content_categories"
        ADD COLUMN "hashtag_collection_id" uuid,
        ADD CONSTRAINT "fk_content_categories_hashtag_collection"
          FOREIGN KEY ("hashtag_collection_id")
          REFERENCES "hashtag_collections"("id") ON DELETE SET NULL
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "content_categories"."hashtag_collection_id" IS
        'Hashtags applied to posts in this category by default. A starting point, not a lock: a post can always be edited.'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "content_categories"
        DROP CONSTRAINT IF EXISTS "fk_content_categories_hashtag_collection",
        DROP COLUMN IF EXISTS "hashtag_collection_id"
    `);
  }
}
