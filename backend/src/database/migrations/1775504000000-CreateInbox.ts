import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The unified inbox: comments, direct messages and reviews from every connected
 * account, in one place, with replies sent back to the platform they came from.
 *
 * Threads are keyed by the platform's own id for the conversation, so a webhook
 * and a scheduled sync that both see the same comment converge on one row instead
 * of racing each other into duplicates.
 */
export class CreateInbox1775504000000 implements MigrationInterface {
  name = 'CreateInbox1775504000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."inbox_channel_enum" AS ENUM('comment', 'dm', 'review');
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."inbox_thread_status_enum" AS ENUM('open', 'pending', 'closed');
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."inbox_message_direction_enum" AS ENUM('inbound', 'outbound');
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."inbox_message_status_enum" AS ENUM('received', 'sending', 'sent', 'failed');
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "inbox_threads" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "social_account_id" uuid NOT NULL,
        "platform" "public"."social_accounts_platform_enum" NOT NULL,
        "channel" "public"."inbox_channel_enum" NOT NULL,
        "external_id" character varying(255) NOT NULL,
        "participant_external_id" character varying(255),
        "participant_name" character varying(255),
        "participant_avatar_url" text,
        "subject" text,
        "permalink_url" text,
        "rating" integer,
        "status" "public"."inbox_thread_status_enum" NOT NULL DEFAULT 'open',
        "unread_count" integer NOT NULL DEFAULT 0,
        "last_message_preview" text,
        "last_message_at" TIMESTAMP WITH TIME ZONE,
        "assigned_to_user_id" uuid,
        "metadata" jsonb DEFAULT '{}',
        CONSTRAINT "PK_inbox_threads" PRIMARY KEY ("id"),
        CONSTRAINT "uq_inbox_threads_account_external" UNIQUE ("social_account_id", "external_id"),
        CONSTRAINT "fk_inbox_threads_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_inbox_threads_account" FOREIGN KEY ("social_account_id")
          REFERENCES "social_accounts"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_inbox_threads_assignee" FOREIGN KEY ("assigned_to_user_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_inbox_threads_organization"
      ON "inbox_threads" ("organization_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_inbox_threads_last_message"
      ON "inbox_threads" ("organization_id", "last_message_at" DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "inbox_messages" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "thread_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "external_id" character varying(255),
        "direction" "public"."inbox_message_direction_enum" NOT NULL,
        "author_external_id" character varying(255),
        "author_name" character varying(255),
        "text" text,
        "media_urls" jsonb DEFAULT '[]',
        "parent_external_id" character varying(255),
        "status" "public"."inbox_message_status_enum" NOT NULL DEFAULT 'received',
        "error_message" text,
        "sent_by_user_id" uuid,
        "sent_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "metadata" jsonb DEFAULT '{}',
        CONSTRAINT "PK_inbox_messages" PRIMARY KEY ("id"),
        CONSTRAINT "uq_inbox_messages_thread_external" UNIQUE ("thread_id", "external_id"),
        CONSTRAINT "fk_inbox_messages_thread" FOREIGN KEY ("thread_id")
          REFERENCES "inbox_threads"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_inbox_messages_sender" FOREIGN KEY ("sent_by_user_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_inbox_messages_thread"
      ON "inbox_messages" ("thread_id", "sent_at")
    `);

    // The page is filtered against this table, so it has to be registered to appear.
    await queryRunner.query(`
      INSERT INTO "sidebar_items" ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider")
      SELECT 'Inbox', '/inbox', 'Forum', 25, true, false
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/inbox')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/inbox'`);
    await queryRunner.query(`DROP TABLE IF EXISTS "inbox_messages"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "inbox_threads"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."inbox_message_status_enum"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."inbox_message_direction_enum"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."inbox_thread_status_enum"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."inbox_channel_enum"`);
  }
}
