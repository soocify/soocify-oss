import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Email in the inbox:
 *  - mailboxes connected over IMAP/SMTP (inbox_email_accounts), passwords encrypted;
 *  - email conversations as inbox threads (platform and channel `email`), owned by a
 *    mailbox instead of a social account;
 *  - an `email_sent` reason for the credits each email costs;
 *  - LinkedIn, job title and website on leads, for AI-written emails;
 *  - per plan: whether email is included (capabilities.hasEmailSending) and how many
 *    mailboxes (limits.maxEmailAccounts). Free plans get none; starter 1, professional
 *    3, agency and enterprise unlimited. Values already set on a plan are kept.
 */
export class InboxEmail1775800200000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TYPE "public"."social_accounts_platform_enum" ADD VALUE IF NOT EXISTS 'email'`);
    await queryRunner.query(`ALTER TYPE "public"."inbox_channel_enum" ADD VALUE IF NOT EXISTS 'email'`);
    await queryRunner.query(`ALTER TYPE "public"."credit_transactions_reason_enum" ADD VALUE IF NOT EXISTS 'email_sent'`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "inbox_email_accounts" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "email_address" character varying(320) NOT NULL,
        "display_name" character varying(200),
        "imap_host" character varying(255) NOT NULL,
        "imap_port" integer NOT NULL DEFAULT 993,
        "imap_secure" boolean NOT NULL DEFAULT true,
        "imap_user" character varying(320) NOT NULL,
        "imap_password" text NOT NULL,
        "smtp_host" character varying(255) NOT NULL,
        "smtp_port" integer NOT NULL DEFAULT 465,
        "smtp_secure" boolean NOT NULL DEFAULT true,
        "smtp_user" character varying(320) NOT NULL,
        "smtp_password" text NOT NULL,
        "signature" text,
        "import_mode" character varying(10) NOT NULL DEFAULT 'replies',
        "is_active" boolean NOT NULL DEFAULT true,
        "uid_validity" character varying(40),
        "last_uid" bigint NOT NULL DEFAULT 0,
        "last_synced_at" TIMESTAMP WITH TIME ZONE,
        "sync_started_at" TIMESTAMP WITH TIME ZONE,
        "last_error" text,
        "created_by_user_id" uuid,
        CONSTRAINT "PK_inbox_email_accounts" PRIMARY KEY ("id"),
        CONSTRAINT "FK_inbox_email_accounts_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_inbox_email_accounts_org" ON "inbox_email_accounts" ("organization_id")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_inbox_email_accounts_org_address" ON "inbox_email_accounts" ("organization_id", "email_address")`,
    );

    await queryRunner.query(`ALTER TABLE "inbox_threads" ALTER COLUMN "social_account_id" DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE "inbox_threads" ADD COLUMN IF NOT EXISTS "email_account_id" uuid`);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "inbox_threads" ADD CONSTRAINT "FK_inbox_threads_email_account"
          FOREIGN KEY ("email_account_id") REFERENCES "inbox_email_accounts"("id") ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object THEN NULL; END $$
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_inbox_threads_email_external" ON "inbox_threads" ("email_account_id", "external_id") WHERE "email_account_id" IS NOT NULL`,
    );

    await queryRunner.query(`ALTER TABLE "inbox_leads" ADD COLUMN IF NOT EXISTS "job_title" character varying(200)`);
    await queryRunner.query(`ALTER TABLE "inbox_leads" ADD COLUMN IF NOT EXISTS "linkedin_url" character varying(500)`);
    await queryRunner.query(`ALTER TABLE "inbox_leads" ADD COLUMN IF NOT EXISTS "website" character varying(500)`);

    // Plans: only where the plan does not already say.
    await queryRunner.query(`
      UPDATE "subscription_plans"
         SET "capabilities" = COALESCE("capabilities", '{}'::jsonb)
               || jsonb_build_object('hasEmailSending', "tier"::text <> 'free')
       WHERE NOT (COALESCE("capabilities", '{}'::jsonb) ? 'hasEmailSending')
    `);
    await queryRunner.query(`
      UPDATE "subscription_plans"
         SET "limits" = COALESCE("limits", '{}'::jsonb)
               || jsonb_build_object('maxEmailAccounts',
                    CASE "tier"::text WHEN 'free' THEN 0 WHEN 'starter' THEN 1 WHEN 'professional' THEN 3 ELSE -1 END)
       WHERE NOT (COALESCE("limits", '{}'::jsonb) ? 'maxEmailAccounts')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE "subscription_plans" SET "capabilities" = "capabilities" - 'hasEmailSending'`);
    await queryRunner.query(`UPDATE "subscription_plans" SET "limits" = "limits" - 'maxEmailAccounts'`);
    await queryRunner.query(`ALTER TABLE "inbox_leads" DROP COLUMN IF EXISTS "website"`);
    await queryRunner.query(`ALTER TABLE "inbox_leads" DROP COLUMN IF EXISTS "linkedin_url"`);
    await queryRunner.query(`ALTER TABLE "inbox_leads" DROP COLUMN IF EXISTS "job_title"`);
    await queryRunner.query(`DELETE FROM "inbox_threads" WHERE "email_account_id" IS NOT NULL`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_inbox_threads_email_external"`);
    await queryRunner.query(`ALTER TABLE "inbox_threads" DROP CONSTRAINT IF EXISTS "FK_inbox_threads_email_account"`);
    await queryRunner.query(`ALTER TABLE "inbox_threads" DROP COLUMN IF EXISTS "email_account_id"`);
    await queryRunner.query(`ALTER TABLE "inbox_threads" ALTER COLUMN "social_account_id" SET NOT NULL`);
    await queryRunner.query(`DROP TABLE IF EXISTS "inbox_email_accounts"`);
    // Enum values cannot be dropped in Postgres; 'email' and 'email_sent' stay unused.
  }
}
