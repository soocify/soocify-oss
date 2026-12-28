import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The three platform-admin surfaces that had a page but no data behind them.
 *
 * Support tickets, email campaigns and notification templates each have a screen
 * in the platform admin that called an endpoint which did not exist — so the page
 * showed a spinner, then an error, on every visit. These are the tables those
 * screens were written against; the shapes come from the interfaces the pages
 * already declare, so nothing on the frontend has to change.
 *
 * `audit_logs` is deliberately absent: it was created long ago and never read.
 * This adds the entity and endpoint for it rather than a second table.
 */
export class CreatePlatformAdminTables1775532000000 implements MigrationInterface {
  name = 'CreatePlatformAdminTables1775532000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "support_tickets" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid,
        "user_id" uuid,
        "subject" character varying(255) NOT NULL,
        "body" text,
        "status" character varying(20) NOT NULL DEFAULT 'open',
        "priority" character varying(20) NOT NULL DEFAULT 'medium',
        -- Who on the platform side picked it up. Null means nobody yet, which is
        -- the queue the support screen is really showing.
        "assigned_to_user_id" uuid,
        "resolved_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "pk_support_tickets" PRIMARY KEY ("id"),
        CONSTRAINT "fk_support_tickets_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE SET NULL,
        CONSTRAINT "fk_support_tickets_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE SET NULL,
        CONSTRAINT "fk_support_tickets_assignee" FOREIGN KEY ("assigned_to_user_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_support_tickets_status"
      ON "support_tickets" ("status", "created_at" DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "email_campaigns" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "name" character varying(255) NOT NULL,
        "subject" character varying(500) NOT NULL,
        "body" text,
        "status" character varying(20) NOT NULL DEFAULT 'draft',
        -- Counted at send time rather than derived: the audience is a query, and
        -- who it matched a month ago is not who it matches today.
        "recipient_count" integer NOT NULL DEFAULT 0,
        "sent_count" integer NOT NULL DEFAULT 0,
        "opened_count" integer NOT NULL DEFAULT 0,
        "clicked_count" integer NOT NULL DEFAULT 0,
        "scheduled_for" TIMESTAMP WITH TIME ZONE,
        "sent_at" TIMESTAMP WITH TIME ZONE,
        "created_by_user_id" uuid,
        CONSTRAINT "pk_email_campaigns" PRIMARY KEY ("id"),
        CONSTRAINT "fk_email_campaigns_creator" FOREIGN KEY ("created_by_user_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "notification_templates" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "name" character varying(120) NOT NULL,
        "type" character varying(20) NOT NULL DEFAULT 'email',
        "subject" character varying(500),
        "body" text,
        -- The pug file this renders, where one exists. The templates are still on
        -- disk; this row is the switch and the record of use, not the content.
        "template_key" character varying(120),
        "is_active" boolean NOT NULL DEFAULT true,
        "sent_count" integer NOT NULL DEFAULT 0,
        "last_sent_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "pk_notification_templates" PRIMARY KEY ("id"),
        CONSTRAINT "uq_notification_templates_key" UNIQUE ("template_key")
      )
    `);

    // Seeded from the templates that already exist in src/templates, so the screen
    // shows the mail this system actually sends rather than an empty table.
    await queryRunner.query(`
      INSERT INTO "notification_templates" ("name", "type", "subject", "template_key")
      VALUES
        ('Account approved', 'email', 'Your account has been approved', 'account-approved'),
        ('Account rejected', 'email', 'About your account request', 'account-rejected'),
        ('Added to organization', 'email', 'You have been added to an organization', 'added-to-organization'),
        ('Client invoice', 'email', 'Your invoice', 'client-invoice'),
        ('Content planned for tomorrow', 'email', 'Content planned for tomorrow', 'content-plan-day-before'),
        ('Content due shortly', 'email', 'Content due shortly', 'content-plan-two-hour'),
        ('Credit receipt', 'email', 'Your credit receipt', 'credit-receipt'),
        ('Invitation', 'email', 'You have been invited', 'invitation'),
        ('Invitation link', 'email', 'Your invitation link', 'invitation-link'),
        ('Invitation answered', 'email', 'An invitation was answered', 'invitation-answered'),
        ('Invoice notice', 'email', 'Invoice notice', 'invoice-notice'),
        ('Marketing email', 'email', 'News from Soocify', 'marketing-email'),
        ('Password reset', 'email', 'Reset your password', 'password-reset'),
        ('Payment failed', 'email', 'Your payment could not be taken', 'payment-failed'),
        ('Payment receipt', 'email', 'Your payment receipt', 'payment-receipt'),
        ('Performance report', 'email', 'Your performance report', 'performance-report'),
        ('Post failed', 'email', 'A post could not be published', 'post-failed'),
        ('Post published', 'email', 'Your post is live', 'post-published'),
        ('Verify email', 'email', 'Confirm your email address', 'verify-email'),
        ('Welcome', 'email', 'Welcome to Soocify', 'welcome')
      ON CONFLICT ("template_key") DO NOTHING
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "notification_templates"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "email_campaigns"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "support_tickets"`);
  }
}
