import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Hashtag collections and RSS feeds — the two things that stop a queue running
 * dry and stop tags drifting.
 *
 * A feed turns a blog into drafts, or straight into a category queue so it
 * publishes on that category's schedule without anyone touching it.
 */
export class CreateContentSources1775520000000 implements MigrationInterface {
  name = 'CreateContentSources1775520000000';

  private static readonly PERMISSION_DEFAULTS: Record<string, string[]> = {
    super_admin: ['read', 'write', 'update', 'delete'],
    admin: ['read', 'write', 'update', 'delete'],
    manager: ['read', 'write', 'update', 'delete'],
    content_creator: ['read', 'write', 'update'],
    viewer: ['read'],
  };

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "hashtag_collections" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "client_id" uuid,
        "name" character varying(120) NOT NULL,
        "hashtags" text[] NOT NULL DEFAULT '{}',
        "use_count" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_hashtag_collections" PRIMARY KEY ("id"),
        CONSTRAINT "fk_hashtag_collections_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_hashtag_collections_client" FOREIGN KEY ("client_id")
          REFERENCES "clients"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_hashtag_collections_organization"
      ON "hashtag_collections" ("organization_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "rss_feeds" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "client_id" uuid,
        "name" character varying(200) NOT NULL,
        "url" text NOT NULL,
        "template" text NOT NULL DEFAULT '{title} {link}',
        "category_id" uuid,
        "social_account_ids" jsonb NOT NULL DEFAULT '[]',
        "max_age_days" integer NOT NULL DEFAULT 7,
        "is_active" boolean NOT NULL DEFAULT true,
        "last_fetched_at" TIMESTAMP WITH TIME ZONE,
        "last_error" text,
        "imported_count" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_rss_feeds" PRIMARY KEY ("id"),
        CONSTRAINT "fk_rss_feeds_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_rss_feeds_client" FOREIGN KEY ("client_id")
          REFERENCES "clients"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_rss_feeds_category" FOREIGN KEY ("category_id")
          REFERENCES "content_categories"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_rss_feeds_organization"
      ON "rss_feeds" ("organization_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "rss_feed_items" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "feed_id" uuid NOT NULL,
        "guid" character varying(500) NOT NULL,
        "title" character varying(500),
        "link" text,
        "published_at" TIMESTAMP WITH TIME ZONE,
        "post_id" uuid,
        CONSTRAINT "PK_rss_feed_items" PRIMARY KEY ("id"),
        CONSTRAINT "uq_rss_feed_items_guid" UNIQUE ("feed_id", "guid"),
        CONSTRAINT "fk_rss_feed_items_feed" FOREIGN KEY ("feed_id")
          REFERENCES "rss_feeds"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_rss_feed_items_post" FOREIGN KEY ("post_id")
          REFERENCES "posts"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_rss_feed_items_feed"
      ON "rss_feed_items" ("feed_id")
    `);

    await queryRunner.query(`
      INSERT INTO "permissions" ("resource", "action", "name", "category", "description", "is_active")
      SELECT v.resource, v.action, v.name, v.category, v.description, true
      FROM (VALUES
        ('hashtags', 'read', 'Read Hashtag Sets', 'Content', 'View saved hashtag collections'),
        ('hashtags', 'write', 'Create Hashtag Sets', 'Content', 'Create hashtag collections'),
        ('hashtags', 'update', 'Update Hashtag Sets', 'Content', 'Edit hashtag collections'),
        ('hashtags', 'delete', 'Delete Hashtag Sets', 'Content', 'Delete hashtag collections'),
        ('feeds', 'read', 'Read Feeds', 'Content', 'View RSS feeds and what they imported'),
        ('feeds', 'write', 'Create Feeds', 'Content', 'Connect an RSS feed'),
        ('feeds', 'update', 'Update Feeds', 'Content', 'Edit or refresh a feed'),
        ('feeds', 'delete', 'Delete Feeds', 'Content', 'Disconnect a feed')
      ) AS v(resource, action, name, category, description)
      WHERE NOT EXISTS (
        SELECT 1 FROM "permissions" p WHERE p."resource" = v.resource AND p."action" = v.action
      )
    `);

    for (const [role, actions] of Object.entries(CreateContentSources1775520000000.PERMISSION_DEFAULTS)) {
      await queryRunner.query(
        `
        INSERT INTO "role_permissions" ("role", "permission_id", "is_granted")
        SELECT $1::"public"."role_permissions_role_enum", p."id", true
        FROM "permissions" p
        WHERE p."resource" IN ('hashtags', 'feeds') AND p."action" = ANY($2::text[])
          AND NOT EXISTS (
            SELECT 1 FROM "role_permissions" rp
            WHERE rp."permission_id" = p."id"
              AND rp."role" = $1::"public"."role_permissions_role_enum"
              AND rp."organization_id" IS NULL
              AND rp."role_id" IS NULL
          )
        ON CONFLICT DO NOTHING
        `,
        [role, actions],
      );

      await queryRunner.query(
        `
        INSERT INTO "role_permissions" ("role", "role_id", "organization_id", "permission_id", "is_granted")
        SELECT
          r."base_role"::text::"public"."role_permissions_role_enum",
          r."id",
          r."organization_id",
          p."id",
          true
        FROM "roles" r
        CROSS JOIN "permissions" p
        WHERE r."base_role" = $1::"public"."users_role_enum"
          AND p."resource" IN ('hashtags', 'feeds') AND p."action" = ANY($2::text[])
          AND NOT EXISTS (
            SELECT 1 FROM "role_permissions" rp
            WHERE rp."role_id" = r."id" AND rp."permission_id" = p."id"
          )
        ON CONFLICT DO NOTHING
        `,
        [role, actions],
      );
    }

    await queryRunner.query(`
      INSERT INTO "sidebar_items" ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider", "allowed_account_types", "required_permission")
      SELECT 'Sources', '/sources', 'RssFeed', 24, true, false,
             '["platform", "company", "agency", "creator"]'::jsonb, 'feeds:read'
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/sources')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/sources'`);
    await queryRunner.query(`
      DELETE FROM "role_permissions"
      WHERE "permission_id" IN (SELECT "id" FROM "permissions" WHERE "resource" IN ('hashtags', 'feeds'))
    `);
    await queryRunner.query(`DELETE FROM "permissions" WHERE "resource" IN ('hashtags', 'feeds')`);
    await queryRunner.query(`DROP TABLE IF EXISTS "rss_feed_items"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "rss_feeds"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "hashtag_collections"`);
  }
}
