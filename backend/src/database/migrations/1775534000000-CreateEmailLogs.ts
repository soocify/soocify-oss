import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Every email this system sends.
 *
 * `notification_logs` covers two content-plan reminders and nothing else, so
 * invoices, invitations, resets and receipts went out with no record at all.
 * This table sits underneath MailService instead, which is the one place all of
 * them pass through.
 */
export class CreateEmailLogs1775534000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE "email_logs" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "organization_id" uuid,
                "user_id" uuid,
                "recipient" varchar(320) NOT NULL,
                "subject" varchar(500),
                "template" varchar(100),
                "category" varchar(40) NOT NULL DEFAULT 'transactional',
                "status" varchar(16) NOT NULL DEFAULT 'sent',
                "error_message" text,
                "sent_at" TIMESTAMP WITH TIME ZONE,
                "body_html" text,
                "opened_at" TIMESTAMP WITH TIME ZONE,
                "last_opened_at" TIMESTAMP WITH TIME ZONE,
                "open_count" integer NOT NULL DEFAULT 0,
                "opened_user_agent" varchar(500),
                "related_type" varchar(40),
                "related_id" uuid,
                "metadata" jsonb DEFAULT '{}',
                CONSTRAINT "PK_email_logs" PRIMARY KEY ("id"),
                CONSTRAINT "FK_email_logs_organization" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL,
                CONSTRAINT "FK_email_logs_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL
            )
        `);

        await queryRunner.query(`CREATE INDEX "idx_email_logs_created" ON "email_logs" ("created_at" DESC)`);
        await queryRunner.query(`CREATE INDEX "idx_email_logs_recipient" ON "email_logs" (LOWER("recipient"))`);
        await queryRunner.query(`CREATE INDEX "idx_email_logs_organization" ON "email_logs" ("organization_id")`);
        await queryRunner.query(`CREATE INDEX "idx_email_logs_template" ON "email_logs" ("template")`);
        await queryRunner.query(`CREATE INDEX "idx_email_logs_status" ON "email_logs" ("status")`);
        // Dedupe support for reminders that must go out once per occurrence — the
        // trial reminders look themselves up by (related_id, template).
        await queryRunner.query(`CREATE INDEX "idx_email_logs_related" ON "email_logs" ("related_type", "related_id")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."idx_email_logs_related"`);
        await queryRunner.query(`DROP INDEX "public"."idx_email_logs_status"`);
        await queryRunner.query(`DROP INDEX "public"."idx_email_logs_template"`);
        await queryRunner.query(`DROP INDEX "public"."idx_email_logs_organization"`);
        await queryRunner.query(`DROP INDEX "public"."idx_email_logs_recipient"`);
        await queryRunner.query(`DROP INDEX "public"."idx_email_logs_created"`);
        await queryRunner.query(`DROP TABLE "email_logs"`);
    }

}
