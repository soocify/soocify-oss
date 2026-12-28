import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Competitor tracking: public accounts benchmarked against your own.
 *
 * Nothing here is connected — no tokens, no OAuth. Rows are populated from whatever a
 * platform publishes openly, which is why only YouTube, Bluesky and Mastodon can fill
 * them today.
 *
 * Note what the posts table does NOT have: impressions, reach, saves or clicks. Those
 * come from insights endpoints requiring the account owner's token, so they are
 * unobtainable for accounts you do not own on every platform.
 */
export class CreateCompetitorTables1775402000000 implements MigrationInterface {
  name = 'CreateCompetitorTables1775402000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "competitor_accounts" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "client_id" uuid,
        "platform" character varying(50) NOT NULL,
        "handle" character varying(255) NOT NULL,
        "platform_account_id" character varying(255),
        "display_name" character varying(255),
        "profile_image_url" text,
        "follower_count" integer,
        "is_active" boolean NOT NULL DEFAULT true,
        "last_synced_at" TIMESTAMP WITH TIME ZONE,
        "last_sync_error" text,
        "metadata" jsonb DEFAULT '{}',
        CONSTRAINT "PK_competitor_accounts" PRIMARY KEY ("id"),
        CONSTRAINT "FK_competitor_accounts_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_competitor_accounts_client" FOREIGN KEY ("client_id")
          REFERENCES "clients"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "idx_competitor_accounts_org" ON "competitor_accounts" ("organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_competitor_accounts_client" ON "competitor_accounts" ("client_id")`,
    );

    // The same competitor must not be added twice for one owner.
    //
    // A plain unique index over a nullable client_id would not do it: SQL treats every
    // NULL as distinct, so organization-level rows could duplicate freely. Postgres 15
    // added NULLS NOT DISTINCT, but this server is older, so the constraint is split
    // into two partial indexes covering each case.
    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_competitor_accounts_unique_client"
        ON "competitor_accounts" ("organization_id", "client_id", "platform", "handle")
        WHERE "client_id" IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_competitor_accounts_unique_org"
        ON "competitor_accounts" ("organization_id", "platform", "handle")
        WHERE "client_id" IS NULL
    `);

    await queryRunner.query(`
      CREATE TABLE "competitor_snapshots" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "competitor_account_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "follower_count" integer,
        "following_count" integer,
        "posts_count" integer,
        "total_views" bigint,
        "captured_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "raw" jsonb DEFAULT '{}',
        CONSTRAINT "PK_competitor_snapshots" PRIMARY KEY ("id"),
        CONSTRAINT "FK_competitor_snapshots_account" FOREIGN KEY ("competitor_account_id")
          REFERENCES "competitor_accounts"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_competitor_snapshots_captured"
        ON "competitor_snapshots" ("competitor_account_id", "captured_at")
    `);

    await queryRunner.query(`
      CREATE TABLE "competitor_posts" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "competitor_account_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "platform_post_id" character varying(255) NOT NULL,
        "content" text,
        "url" text,
        "media_urls" jsonb DEFAULT '[]',
        "content_type" character varying(20),
        "likes" integer NOT NULL DEFAULT 0,
        "comments" integer NOT NULL DEFAULT 0,
        "shares" integer NOT NULL DEFAULT 0,
        "views" bigint,
        "follower_count_at_capture" integer,
        "published_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "raw" jsonb DEFAULT '{}',
        CONSTRAINT "PK_competitor_posts" PRIMARY KEY ("id"),
        CONSTRAINT "FK_competitor_posts_account" FOREIGN KEY ("competitor_account_id")
          REFERENCES "competitor_accounts"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_competitor_posts_account_published"
        ON "competitor_posts" ("competitor_account_id", "published_at")
    `);

    // Re-syncing must update a post's engagement, not insert it again.
    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_competitor_posts_unique"
        ON "competitor_posts" ("competitor_account_id", "platform_post_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "competitor_posts"`);
    await queryRunner.query(`DROP TABLE "competitor_snapshots"`);
    await queryRunner.query(`DROP TABLE "competitor_accounts"`);
  }
}
