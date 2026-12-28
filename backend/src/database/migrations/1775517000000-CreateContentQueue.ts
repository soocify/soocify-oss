import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Content categories, their time slots, and the queue behaviour that hangs off
 * them.
 *
 * Scheduling a post one moment at a time does not scale past a few a week: the
 * work is picking a time, over and over, forever. A category says when it
 * publishes — Tuesdays at 09:30, Fridays at 17:00 — and posts are dropped into
 * it. The queue fills the slots as they come round.
 *
 * An evergreen category recycles: a published post goes back to the end of its
 * own queue instead of being spent, until the post's expiry passes. Variations
 * keep the repeats from reading like a stuck record.
 */
export class CreateContentQueue1775517000000 implements MigrationInterface {
  name = 'CreateContentQueue1775517000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "content_categories" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "client_id" uuid,
        "name" character varying(120) NOT NULL,
        "description" text,
        "color" character varying(20) NOT NULL DEFAULT '#1976d2',
        "recycle" boolean NOT NULL DEFAULT false,
        "is_active" boolean NOT NULL DEFAULT true,
        "sort_order" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_content_categories" PRIMARY KEY ("id"),
        CONSTRAINT "fk_content_categories_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_content_categories_client" FOREIGN KEY ("client_id")
          REFERENCES "clients"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_content_categories_organization"
      ON "content_categories" ("organization_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "category_time_slots" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "category_id" uuid NOT NULL,
        "day_of_week" integer NOT NULL,
        "time_of_day" character varying(5) NOT NULL,
        "is_active" boolean NOT NULL DEFAULT true,
        "last_filled_for" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_category_time_slots" PRIMARY KEY ("id"),
        CONSTRAINT "uq_category_time_slots_slot" UNIQUE ("category_id", "day_of_week", "time_of_day"),
        CONSTRAINT "fk_category_time_slots_category" FOREIGN KEY ("category_id")
          REFERENCES "content_categories"("id") ON DELETE CASCADE,
        CONSTRAINT "chk_category_time_slots_day" CHECK ("day_of_week" BETWEEN 0 AND 6)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_category_time_slots_category"
      ON "category_time_slots" ("category_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "post_variations" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "post_id" uuid NOT NULL,
        "content" text NOT NULL,
        "media_urls" text[],
        "sort_order" integer NOT NULL DEFAULT 0,
        "last_used_at" TIMESTAMP WITH TIME ZONE,
        "use_count" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_post_variations" PRIMARY KEY ("id"),
        CONSTRAINT "fk_post_variations_post" FOREIGN KEY ("post_id")
          REFERENCES "posts"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_post_variations_post"
      ON "post_variations" ("post_id")
    `);

    await queryRunner.query(`
      ALTER TABLE "posts"
        ADD COLUMN IF NOT EXISTS "category_id" uuid,
        ADD COLUMN IF NOT EXISTS "queued_at" TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS "expires_at" TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS "publish_count" integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "last_published_at" TIMESTAMP WITH TIME ZONE
    `);

    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "posts" ADD CONSTRAINT "fk_posts_category"
          FOREIGN KEY ("category_id") REFERENCES "content_categories"("id") ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);

    // The queue reads "next in this category", which is this index exactly.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_posts_category_queue"
      ON "posts" ("category_id", "queued_at")
    `);

    await queryRunner.query(`
      INSERT INTO "sidebar_items" ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider", "allowed_account_types", "required_permission")
      SELECT 'Categories', '/categories', 'Category', 22, true, false,
             '["platform", "company", "agency", "creator"]'::jsonb, 'posts:read'
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/categories')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/categories'`);
    await queryRunner.query(`ALTER TABLE "posts" DROP CONSTRAINT IF EXISTS "fk_posts_category"`);
    await queryRunner.query(`
      ALTER TABLE "posts"
        DROP COLUMN IF EXISTS "category_id",
        DROP COLUMN IF EXISTS "queued_at",
        DROP COLUMN IF EXISTS "expires_at",
        DROP COLUMN IF EXISTS "publish_count",
        DROP COLUMN IF EXISTS "last_published_at"
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS "post_variations"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "category_time_slots"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "content_categories"`);
  }
}
