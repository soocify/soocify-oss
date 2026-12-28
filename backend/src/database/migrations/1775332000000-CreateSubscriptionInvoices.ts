import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateSubscriptionInvoices1775332000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        // Reuse the same set of statuses as client invoices, under a dedicated enum type.
        await queryRunner.query(`
            CREATE TYPE "public"."subscription_invoices_status_enum" AS ENUM('draft', 'pending', 'sent', 'paid', 'partially_paid', 'overdue', 'cancelled', 'refunded')
        `);

        await queryRunner.query(`
            CREATE TABLE "subscription_invoices" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "organization_id" uuid NOT NULL,
                "subscription_id" uuid,
                "invoice_number" varchar(50) NOT NULL UNIQUE,
                "status" "public"."subscription_invoices_status_enum" NOT NULL DEFAULT 'draft',
                "plan_name" varchar(100),
                "billing_cycle" varchar(20) NOT NULL,
                "amount" decimal(10,2) NOT NULL DEFAULT 0,
                "currency" varchar(3) NOT NULL DEFAULT 'NPR',
                "period_start" TIMESTAMP WITH TIME ZONE NOT NULL,
                "period_end" TIMESTAMP WITH TIME ZONE NOT NULL,
                "issue_date" TIMESTAMP WITH TIME ZONE NOT NULL,
                "due_date" TIMESTAMP WITH TIME ZONE NOT NULL,
                "paid_date" TIMESTAMP WITH TIME ZONE,
                "payment_method" varchar(50),
                "payment_reference" varchar(255),
                "payment_submitted_at" TIMESTAMP WITH TIME ZONE,
                "confirmed_by_user_id" uuid,
                "reminder_sent_at" TIMESTAMP WITH TIME ZONE,
                "overdue_reminder_sent_at" TIMESTAMP WITH TIME ZONE,
                "notes" text,
                "metadata" jsonb DEFAULT '{}',
                CONSTRAINT "PK_subscription_invoices" PRIMARY KEY ("id"),
                CONSTRAINT "FK_subscription_invoices_organization" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
                CONSTRAINT "FK_subscription_invoices_subscription" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE SET NULL
            )
        `);

        await queryRunner.query(`CREATE INDEX "idx_subscription_invoices_organization" ON "subscription_invoices" ("organization_id")`);
        await queryRunner.query(`CREATE INDEX "idx_subscription_invoices_subscription" ON "subscription_invoices" ("subscription_id")`);
        await queryRunner.query(`CREATE INDEX "idx_subscription_invoices_status" ON "subscription_invoices" ("status")`);
        await queryRunner.query(`CREATE INDEX "idx_subscription_invoices_number" ON "subscription_invoices" ("invoice_number")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."idx_subscription_invoices_number"`);
        await queryRunner.query(`DROP INDEX "public"."idx_subscription_invoices_status"`);
        await queryRunner.query(`DROP INDEX "public"."idx_subscription_invoices_subscription"`);
        await queryRunner.query(`DROP INDEX "public"."idx_subscription_invoices_organization"`);
        await queryRunner.query(`DROP TABLE "subscription_invoices"`);
        await queryRunner.query(`DROP TYPE "public"."subscription_invoices_status_enum"`);
    }

}
