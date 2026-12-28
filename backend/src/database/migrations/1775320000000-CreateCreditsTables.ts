import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateCreditsTables1775320000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        // Create transaction type enum
        await queryRunner.query(`
            CREATE TYPE "public"."credit_transactions_type_enum" AS ENUM('credit', 'debit')
        `);

        // Create transaction reason enum
        await queryRunner.query(`
            CREATE TYPE "public"."credit_transactions_reason_enum" AS ENUM('voucher_applied', 'post_created', 'media_upload', 'api_call', 'manual_adjustment', 'refund', 'subscription')
        `);

        // Create voucher status enum
        await queryRunner.query(`
            CREATE TYPE "public"."vouchers_status_enum" AS ENUM('active', 'used', 'expired', 'disabled')
        `);

        // Create vouchers table
        await queryRunner.query(`
            CREATE TABLE "vouchers" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "code" varchar(50) NOT NULL UNIQUE,
                "credit_amount" decimal(10,2) NOT NULL,
                "status" "public"."vouchers_status_enum" NOT NULL DEFAULT 'active',
                "used_by_organization_id" uuid,
                "used_at" TIMESTAMP WITH TIME ZONE,
                "expires_at" TIMESTAMP WITH TIME ZONE,
                "description" text,
                "max_uses" integer NOT NULL DEFAULT 1,
                "times_used" integer NOT NULL DEFAULT 0,
                CONSTRAINT "PK_vouchers" PRIMARY KEY ("id"),
                CONSTRAINT "FK_vouchers_organization" FOREIGN KEY ("used_by_organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL
            )
        `);

        // Create credit_transactions table
        await queryRunner.query(`
            CREATE TABLE "credit_transactions" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "organization_id" uuid NOT NULL,
                "user_id" uuid,
                "type" "public"."credit_transactions_type_enum" NOT NULL,
                "reason" "public"."credit_transactions_reason_enum" NOT NULL,
                "amount" decimal(10,2) NOT NULL,
                "balance_after" decimal(10,2) NOT NULL,
                "description" text,
                "metadata" jsonb,
                CONSTRAINT "PK_credit_transactions" PRIMARY KEY ("id"),
                CONSTRAINT "FK_credit_transactions_organization" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
                CONSTRAINT "FK_credit_transactions_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL
            )
        `);

        // Create indexes for vouchers
        await queryRunner.query(`CREATE UNIQUE INDEX "idx_voucher_code" ON "vouchers" ("code")`);
        await queryRunner.query(`CREATE INDEX "idx_voucher_status" ON "vouchers" ("status")`);

        // Create indexes for credit_transactions
        await queryRunner.query(`CREATE INDEX "idx_credit_org" ON "credit_transactions" ("organization_id")`);
        await queryRunner.query(`CREATE INDEX "idx_credit_type" ON "credit_transactions" ("type")`);
        await queryRunner.query(`CREATE INDEX "idx_credit_created" ON "credit_transactions" ("created_at")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Drop indexes
        await queryRunner.query(`DROP INDEX "public"."idx_credit_created"`);
        await queryRunner.query(`DROP INDEX "public"."idx_credit_type"`);
        await queryRunner.query(`DROP INDEX "public"."idx_credit_org"`);
        await queryRunner.query(`DROP INDEX "public"."idx_voucher_status"`);
        await queryRunner.query(`DROP INDEX "public"."idx_voucher_code"`);

        // Drop tables
        await queryRunner.query(`DROP TABLE "credit_transactions"`);
        await queryRunner.query(`DROP TABLE "vouchers"`);

        // Drop enums
        await queryRunner.query(`DROP TYPE "public"."vouchers_status_enum"`);
        await queryRunner.query(`DROP TYPE "public"."credit_transactions_reason_enum"`);
        await queryRunner.query(`DROP TYPE "public"."credit_transactions_type_enum"`);
    }

}
