import { MigrationInterface, QueryRunner } from "typeorm";

export class AddClientBillingAndInvoices1775319427524 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        // Create billing cycle enum
        await queryRunner.query(`
            CREATE TYPE "public"."client_billings_billing_cycle_enum" AS ENUM('weekly', 'biweekly', 'monthly', 'quarterly', 'yearly', 'custom')
        `);

        // Create billing status enum
        await queryRunner.query(`
            CREATE TYPE "public"."client_billings_status_enum" AS ENUM('active', 'paused', 'cancelled')
        `);

        // Create invoice status enum
        await queryRunner.query(`
            CREATE TYPE "public"."client_invoices_status_enum" AS ENUM('draft', 'pending', 'sent', 'paid', 'partially_paid', 'overdue', 'cancelled', 'refunded')
        `);

        // Create client_billings table
        await queryRunner.query(`
            CREATE TABLE "client_billings" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "client_id" uuid NOT NULL UNIQUE,
                "billing_cycle" "public"."client_billings_billing_cycle_enum" NOT NULL DEFAULT 'monthly',
                "rate" decimal(10,2) NOT NULL DEFAULT 0,
                "currency" varchar(3) NOT NULL DEFAULT 'USD',
                "status" "public"."client_billings_status_enum" NOT NULL DEFAULT 'active',
                "billing_day" integer NOT NULL DEFAULT 1,
                "next_billing_date" TIMESTAMP WITH TIME ZONE,
                "last_billed_date" TIMESTAMP WITH TIME ZONE,
                "auto_generate_invoice" boolean NOT NULL DEFAULT true,
                "send_invoice_email" boolean NOT NULL DEFAULT false,
                "notes" text,
                "metadata" jsonb DEFAULT '{}',
                CONSTRAINT "PK_client_billings" PRIMARY KEY ("id"),
                CONSTRAINT "FK_client_billings_client" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE
            )
        `);

        // Create client_invoices table
        await queryRunner.query(`
            CREATE TABLE "client_invoices" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "client_id" uuid NOT NULL,
                "organization_id" uuid NOT NULL,
                "invoice_number" varchar(50) NOT NULL UNIQUE,
                "status" "public"."client_invoices_status_enum" NOT NULL DEFAULT 'draft',
                "issue_date" TIMESTAMP WITH TIME ZONE NOT NULL,
                "due_date" TIMESTAMP WITH TIME ZONE NOT NULL,
                "paid_date" TIMESTAMP WITH TIME ZONE,
                "subtotal" decimal(10,2) NOT NULL DEFAULT 0,
                "tax_rate" decimal(10,2) NOT NULL DEFAULT 0,
                "tax_amount" decimal(10,2) NOT NULL DEFAULT 0,
                "discount_amount" decimal(10,2) NOT NULL DEFAULT 0,
                "total" decimal(10,2) NOT NULL DEFAULT 0,
                "amount_paid" decimal(10,2) NOT NULL DEFAULT 0,
                "amount_due" decimal(10,2) NOT NULL DEFAULT 0,
                "currency" varchar(3) NOT NULL DEFAULT 'USD',
                "notes" text,
                "terms" text,
                "payment_instructions" text,
                "payment_method" varchar(255),
                "transaction_id" varchar(255),
                "sent_at" TIMESTAMP WITH TIME ZONE,
                "sent_to_email" varchar(255),
                "metadata" jsonb DEFAULT '{}',
                CONSTRAINT "PK_client_invoices" PRIMARY KEY ("id"),
                CONSTRAINT "FK_client_invoices_client" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE,
                CONSTRAINT "FK_client_invoices_organization" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
            )
        `);

        // Create client_invoice_items table
        await queryRunner.query(`
            CREATE TABLE "client_invoice_items" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "invoice_id" uuid NOT NULL,
                "description" varchar(255) NOT NULL,
                "quantity" decimal(10,2) NOT NULL DEFAULT 1,
                "unit_price" decimal(10,2) NOT NULL DEFAULT 0,
                "amount" decimal(10,2) NOT NULL DEFAULT 0,
                "sort_order" integer NOT NULL DEFAULT 0,
                CONSTRAINT "PK_client_invoice_items" PRIMARY KEY ("id"),
                CONSTRAINT "FK_client_invoice_items_invoice" FOREIGN KEY ("invoice_id") REFERENCES "client_invoices"("id") ON DELETE CASCADE
            )
        `);

        // Create indexes
        await queryRunner.query(`CREATE INDEX "idx_client_billings_client" ON "client_billings" ("client_id")`);
        await queryRunner.query(`CREATE INDEX "idx_client_invoices_client" ON "client_invoices" ("client_id")`);
        await queryRunner.query(`CREATE INDEX "idx_client_invoices_organization" ON "client_invoices" ("organization_id")`);
        await queryRunner.query(`CREATE INDEX "idx_client_invoices_status" ON "client_invoices" ("status")`);
        await queryRunner.query(`CREATE INDEX "idx_client_invoices_number" ON "client_invoices" ("invoice_number")`);
        await queryRunner.query(`CREATE INDEX "idx_client_invoice_items_invoice" ON "client_invoice_items" ("invoice_id")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Drop indexes
        await queryRunner.query(`DROP INDEX "public"."idx_client_invoice_items_invoice"`);
        await queryRunner.query(`DROP INDEX "public"."idx_client_invoices_number"`);
        await queryRunner.query(`DROP INDEX "public"."idx_client_invoices_status"`);
        await queryRunner.query(`DROP INDEX "public"."idx_client_invoices_organization"`);
        await queryRunner.query(`DROP INDEX "public"."idx_client_invoices_client"`);
        await queryRunner.query(`DROP INDEX "public"."idx_client_billings_client"`);

        // Drop tables
        await queryRunner.query(`DROP TABLE "client_invoice_items"`);
        await queryRunner.query(`DROP TABLE "client_invoices"`);
        await queryRunner.query(`DROP TABLE "client_billings"`);

        // Drop enums
        await queryRunner.query(`DROP TYPE "public"."client_invoices_status_enum"`);
        await queryRunner.query(`DROP TYPE "public"."client_billings_status_enum"`);
        await queryRunner.query(`DROP TYPE "public"."client_billings_billing_cycle_enum"`);
    }

}
