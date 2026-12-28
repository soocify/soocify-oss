import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The blog moves from a hardcoded file in the frontend to the database, edited
 * from the platform admin. The posts that file held are carried over as published.
 */
export class CreateBlogPosts1775772000000 implements MigrationInterface {
  name = "CreateBlogPosts1775772000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TYPE "public"."blog_posts_status_enum" AS ENUM('draft', 'published')`);
    await queryRunner.query(`
      CREATE TABLE "blog_posts" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "slug" character varying(160) NOT NULL,
        "title" character varying(200) NOT NULL,
        "summary" text NOT NULL DEFAULT '',
        "tag" character varying(40) NOT NULL DEFAULT 'Product',
        "body" text NOT NULL DEFAULT '',
        "cover_image_url" character varying(1000),
        "reading_minutes" integer NOT NULL DEFAULT 1,
        "status" "public"."blog_posts_status_enum" NOT NULL DEFAULT 'draft',
        "published_at" TIMESTAMP WITH TIME ZONE,
        "author_id" uuid,
        CONSTRAINT "PK_blog_posts_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_blog_posts_author" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`CREATE UNIQUE INDEX "IDX_blog_posts_slug" ON "blog_posts" ("slug")`);
    await queryRunner.query(`CREATE INDEX "IDX_blog_posts_status" ON "blog_posts" ("status")`);

    for (const post of SEED_POSTS) {
      await queryRunner.query(
        `INSERT INTO "blog_posts" ("slug", "title", "summary", "tag", "body", "reading_minutes", "status", "published_at")
         VALUES ($1, $2, $3, $4, $5, $6, 'published', $7)
         ON CONFLICT ("slug") DO NOTHING`,
        [post.slug, post.title, post.summary, post.tag, post.body, post.readingMinutes, post.publishedAt],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "blog_posts"`);
    await queryRunner.query(`DROP TYPE "public"."blog_posts_status_enum"`);
  }
}

const SEED_POSTS = [
  {
    "slug": "one-calendar-twelve-networks",
    "title": "One calendar, twelve networks",
    "summary": "Why the calendar is the centre of Soocify, and what that means for how posts move through it.",
    "tag": "Product",
    "publishedAt": "2026-02-18T09:00:00Z",
    "readingMinutes": 4,
    "body": "<p>Most scheduling tools are a list with a date column. That works until you have more than one account, at which point the only question you actually care about — what is going out this week, and where — becomes the hardest one to answer.</p>\n<p>So Soocify puts the calendar first. Everything queued, published or waiting sits on one grid, filtered by account, client or category when you want to see a single stream.</p>\n<h2>Moving a post</h2>\n<p>Drag it. The post keeps its content, its accounts and its approval state; only the time changes. That holds right up until it publishes, after which the calendar shows it as history rather than a plan.</p>\n<h2>Twelve networks, one composer</h2>\n<p>You write once and adjust per network where the wording should differ. The composer knows what each network will reject — length, media type, aspect ratio — and says so before the post is queued rather than after it fails.</p>\n<p>The full list is Facebook, Instagram, Twitter/X, TikTok, LinkedIn, YouTube, Threads, Bluesky, Mastodon, Pinterest, Google Business and WhatsApp.</p>\n<h2>What happens when something fails</h2>\n<p>A network can still refuse a post at the moment of publishing. When that happens the post is marked failed and you get an email naming the network and the reason, so it is fixed the same day instead of discovered a week later.</p>"
  },
  {
    "slug": "how-approvals-work",
    "title": "How approvals work",
    "summary": "Roles decide who can publish. Approvals are what happens to everyone else’s posts.",
    "tag": "Teams",
    "publishedAt": "2026-01-27T09:00:00Z",
    "readingMinutes": 3,
    "body": "<p>Approvals exist because most teams have more people who write than people who are accountable for what goes out. The rule is simple: a role either carries the right to publish or it does not.</p>\n<h2>Drafting without publishing</h2>\n<p>Give a role the ability to create posts but not publish them, and everything it writes lands in Approvals instead of the queue. Nothing publishes while it is waiting on a decision — there is no timer that quietly lets it through.</p>\n<h2>Reviewing</h2>\n<p>A reviewer approves it, which sends it to the queue at its scheduled time, or sends it back with a comment. Sending back returns the post to its author with the note attached, so the reason travels with the work.</p>\n<h2>Agencies</h2>\n<p>On agency plans each client is a separate space with its own posts, accounts and settings. Approvals follow the same rule inside each one, so a reviewer on one client never sees another client’s queue.</p>"
  },
  {
    "slug": "connecting-accounts-safely",
    "title": "Why we never ask for your social password",
    "summary": "Every connection is an OAuth handshake, which is also why tokens expire and what to do when they do.",
    "tag": "Security",
    "publishedAt": "2025-12-09T09:00:00Z",
    "readingMinutes": 3,
    "body": "<p>Soocify publishes on your behalf through each network’s official API. Connecting an account opens that network’s own authorisation window, you approve it there, and the network hands us a token scoped to what we asked for.</p>\n<p>We never see a password, and there is nothing in our database that could be used to sign in as you anywhere.</p>\n<h2>Why connections expire</h2>\n<p>Networks expire access tokens. Some do it on a fixed schedule regardless of how active the account is; others expire them when a password changes or an app permission is reviewed. This is a feature of the design, not a fault in it.</p>\n<p>Soocify warns you before a token lapses rather than after, because a silent expiry means a week of posts that never went out.</p>\n<h2>Reconnecting</h2>\n<p>Reconnect from the social accounts screen. Your scheduled posts are untouched — they are attached to the account, not the token — so the queue resumes as soon as the connection is live again.</p>\n<h2>Revoking</h2>\n<p>Disconnect from Soocify, or revoke from the network’s own settings. Either works, and the effect is immediate in both directions.</p>"
  }
];
