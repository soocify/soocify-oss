import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The community feed: posts, follows, likes, comments, and the moderation
 * records a public feed cannot ship without.
 *
 * Cross-organization by design — the follow graph is between organizations, the
 * same unit the marketplace already treats as a creator. That makes the feed a
 * public surface, which is why `community_reports` and `community_blocks` are
 * created here rather than left for later: both app stores reject
 * user-generated-content apps that give people no way to report or block, and
 * retrofitting moderation onto a live feed means moderating a backlog.
 */
export class CreateCommunity1775670000000 implements MigrationInterface {
  name = 'CreateCommunity1775670000000';

  /** Who gets what, out of the box. Each organization's own roles are updated too. */
  private static readonly GRANTS: Record<string, Record<string, string[]>> = {
    community: {
      super_admin: ['read', 'write', 'moderate'],
      admin: ['read', 'write'],
      manager: ['read', 'write'],
      content_creator: ['read', 'write'],
      viewer: ['read'],
      client: ['read'],
    },
  };

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "community_posts" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "author_organization_id" uuid NOT NULL,
        "author_user_id" uuid,
        "body" text,
        "media" jsonb NOT NULL DEFAULT '[]',
        "music_id" uuid,
        "remix_of_post_id" uuid,
        "edit_recipe" jsonb,
        "hashtags" jsonb NOT NULL DEFAULT '[]',
        "visibility" character varying(16) NOT NULL DEFAULT 'public',
        "state" character varying(16) NOT NULL DEFAULT 'active',
        "like_count" integer NOT NULL DEFAULT 0,
        "comment_count" integer NOT NULL DEFAULT 0,
        "share_count" integer NOT NULL DEFAULT 0,
        "remix_count" integer NOT NULL DEFAULT 0,
        "is_ai_generated" boolean NOT NULL DEFAULT false,
        CONSTRAINT "pk_community_posts" PRIMARY KEY ("id"),
        CONSTRAINT "fk_community_posts_org" FOREIGN KEY ("author_organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_community_posts_user" FOREIGN KEY ("author_user_id")
          REFERENCES "users"("id") ON DELETE SET NULL,
        -- SET NULL, not CASCADE: deleting an original must not silently delete
        -- everything anybody built from it.
        CONSTRAINT "fk_community_posts_remix_of" FOREIGN KEY ("remix_of_post_id")
          REFERENCES "community_posts"("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_posts_author_org" ON "community_posts" ("author_organization_id")`,
    );
    // The feed's own index: every feed query filters on state and orders by
    // created_at descending.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_posts_state_created" ON "community_posts" ("state", "created_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_posts_remix_of" ON "community_posts" ("remix_of_post_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "community_follows" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "follower_organization_id" uuid NOT NULL,
        "followee_organization_id" uuid NOT NULL,
        "follower_user_id" uuid,
        CONSTRAINT "pk_community_follows" PRIMARY KEY ("id"),
        CONSTRAINT "fk_community_follows_follower" FOREIGN KEY ("follower_organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_community_follows_followee" FOREIGN KEY ("followee_organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        -- Following yourself is not a state any request should be able to create.
        CONSTRAINT "ck_community_follows_not_self"
          CHECK ("follower_organization_id" <> "followee_organization_id")
      )
    `);

    // What makes a double-tapped follow idempotent rather than two rows.
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_community_follows_pair" ON "community_follows" ("follower_organization_id", "followee_organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_follows_follower" ON "community_follows" ("follower_organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_follows_followee" ON "community_follows" ("followee_organization_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "community_reactions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "post_id" uuid NOT NULL,
        "user_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "type" character varying(16) NOT NULL DEFAULT 'like',
        CONSTRAINT "pk_community_reactions" PRIMARY KEY ("id"),
        CONSTRAINT "fk_community_reactions_post" FOREIGN KEY ("post_id")
          REFERENCES "community_posts"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_community_reactions_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);

    // The guard that makes liking idempotent: a retried request on a flaky
    // mobile connection hits this rather than inflating a count.
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_community_reactions_post_user_type" ON "community_reactions" ("post_id", "user_id", "type")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_reactions_post" ON "community_reactions" ("post_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_reactions_user" ON "community_reactions" ("user_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "community_comments" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "post_id" uuid NOT NULL,
        "parent_comment_id" uuid,
        "author_user_id" uuid,
        "author_organization_id" uuid NOT NULL,
        "body" text NOT NULL,
        "like_count" integer NOT NULL DEFAULT 0,
        "reply_count" integer NOT NULL DEFAULT 0,
        "state" character varying(16) NOT NULL DEFAULT 'active',
        CONSTRAINT "pk_community_comments" PRIMARY KEY ("id"),
        CONSTRAINT "fk_community_comments_post" FOREIGN KEY ("post_id")
          REFERENCES "community_posts"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_community_comments_parent" FOREIGN KEY ("parent_comment_id")
          REFERENCES "community_comments"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_community_comments_user" FOREIGN KEY ("author_user_id")
          REFERENCES "users"("id") ON DELETE SET NULL,
        CONSTRAINT "fk_community_comments_org" FOREIGN KEY ("author_organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_comments_post" ON "community_comments" ("post_id", "created_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_comments_parent" ON "community_comments" ("parent_comment_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_comments_author_user" ON "community_comments" ("author_user_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "community_blocks" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "blocker_organization_id" uuid NOT NULL,
        "blocked_organization_id" uuid NOT NULL,
        "created_by_user_id" uuid,
        CONSTRAINT "pk_community_blocks" PRIMARY KEY ("id"),
        CONSTRAINT "fk_community_blocks_blocker" FOREIGN KEY ("blocker_organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_community_blocks_blocked" FOREIGN KEY ("blocked_organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "ck_community_blocks_not_self"
          CHECK ("blocker_organization_id" <> "blocked_organization_id")
      )
    `);

    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_community_blocks_pair" ON "community_blocks" ("blocker_organization_id", "blocked_organization_id")`,
    );
    // Both directions are indexed because every feed read checks both: a blocked
    // account that can still watch is not blocked in the way the person meant.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_blocks_blocker" ON "community_blocks" ("blocker_organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_blocks_blocked" ON "community_blocks" ("blocked_organization_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "community_reports" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "subject_type" character varying(16) NOT NULL,
        "subject_id" uuid NOT NULL,
        "reporter_user_id" uuid,
        "reporter_organization_id" uuid NOT NULL,
        "reason" character varying(32) NOT NULL,
        "detail" text,
        "status" character varying(16) NOT NULL DEFAULT 'open',
        "reviewed_by_user_id" uuid,
        "reviewed_at" TIMESTAMP WITH TIME ZONE,
        "review_note" text,
        CONSTRAINT "pk_community_reports" PRIMARY KEY ("id"),
        CONSTRAINT "fk_community_reports_reporter" FOREIGN KEY ("reporter_user_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);

    // The queue reads open reports oldest first.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_reports_status_created" ON "community_reports" ("status", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_community_reports_subject" ON "community_reports" ("subject_type", "subject_id")`,
    );
    // One open report per person per thing, so the button cannot be used to file
    // the same complaint fifty times and distort the queue.
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_community_reports_one_open_per_reporter"
        ON "community_reports" ("subject_type", "subject_id", "reporter_user_id")
        WHERE "status" = 'open'
    `);

    await queryRunner.query(`
      INSERT INTO "permissions" ("resource", "action", "name", "category", "description", "is_active")
      SELECT v.resource, v.action, v.name, v.category, v.description, true
      FROM (VALUES
        ('community', 'read', 'Read Community', 'Community', 'Browse the community feed and profiles'),
        ('community', 'write', 'Post to Community', 'Community', 'Publish, comment, like and recreate in the community'),
        ('community', 'moderate', 'Moderate Community', 'Community', 'Review reported posts and comments and act on them')
      ) AS v(resource, action, name, category, description)
      WHERE NOT EXISTS (
        SELECT 1 FROM "permissions" p WHERE p."resource" = v.resource AND p."action" = v.action
      )
    `);

    for (const [resource, roles] of Object.entries(CreateCommunity1775670000000.GRANTS)) {
      for (const [role, actions] of Object.entries(roles)) {
        await queryRunner.query(
          `
          INSERT INTO "role_permissions" ("role", "permission_id", "is_granted")
          SELECT $1::"public"."role_permissions_role_enum", p."id", true
          FROM "permissions" p
          WHERE p."resource" = $3 AND p."action" = ANY($2::text[])
            AND NOT EXISTS (
              SELECT 1 FROM "role_permissions" rp
              WHERE rp."permission_id" = p."id"
                AND rp."role" = $1::"public"."role_permissions_role_enum"
                AND rp."organization_id" IS NULL
                AND rp."role_id" IS NULL
            )
          ON CONFLICT DO NOTHING
          `,
          [role, actions, resource],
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
            AND p."resource" = $3 AND p."action" = ANY($2::text[])
            AND NOT EXISTS (
              SELECT 1 FROM "role_permissions" rp
              WHERE rp."role_id" = r."id" AND rp."permission_id" = p."id"
            )
          ON CONFLICT DO NOTHING
          `,
          [role, actions, resource],
        );
      }
    }

    // Every account type: the community is the one surface where a creator, a
    // company and an agency all appear side by side.
    await queryRunner.query(`
      INSERT INTO "sidebar_items"
        ("label", "path", "icon_name", "sort_order", "allowed_account_types", "required_permission", "description")
      SELECT v.label, v.path, v.icon, v.sort_order, v.account_types::jsonb, v.permission, v.description
      FROM (VALUES
        ('Community', '/community-feed', 'Groups', 19, '["company", "agency", "creator", "client"]', 'community:read', 'Posts from creators and companies across the platform')
      ) AS v(label, path, icon, sort_order, account_types, permission, description)
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" s WHERE s."path" = v.path)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/community-feed'`);
    await queryRunner.query(`
      DELETE FROM "role_permissions"
      WHERE "permission_id" IN (
        SELECT "id" FROM "permissions" WHERE "resource" = 'community'
      )
    `);
    await queryRunner.query(`DELETE FROM "permissions" WHERE "resource" = 'community'`);

    await queryRunner.query(`DROP TABLE IF EXISTS "community_reports"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "community_blocks"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "community_comments"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "community_reactions"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "community_follows"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "community_posts"`);
  }
}
