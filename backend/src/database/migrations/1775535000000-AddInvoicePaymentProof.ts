import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Screenshots of a manual payment.
 *
 * A transaction reference alone is a number somebody typed; whoever confirms it
 * had to take it on trust or go digging in a bank statement. A screenshot of the
 * eSewa/Khalti/bank confirmation is what actually gets checked, so it belongs on
 * the invoice.
 */
export class AddInvoicePaymentProof1775535000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            ALTER TABLE "subscription_invoices"
            ADD COLUMN "payment_proof_urls" jsonb NOT NULL DEFAULT '[]'
        `);
        await queryRunner.query(`
            ALTER TABLE "subscription_invoices"
            ADD COLUMN "payment_note" text
        `);
        // Why a submission was turned down, shown back to the customer so they can
        // fix it rather than resubmit the same thing.
        await queryRunner.query(`
            ALTER TABLE "subscription_invoices"
            ADD COLUMN "rejection_reason" text
        `);
        await queryRunner.query(`
            ALTER TABLE "subscription_invoices"
            ADD COLUMN "rejected_at" TIMESTAMP WITH TIME ZONE
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "subscription_invoices" DROP COLUMN "rejected_at"`);
        await queryRunner.query(`ALTER TABLE "subscription_invoices" DROP COLUMN "rejection_reason"`);
        await queryRunner.query(`ALTER TABLE "subscription_invoices" DROP COLUMN "payment_note"`);
        await queryRunner.query(`ALTER TABLE "subscription_invoices" DROP COLUMN "payment_proof_urls"`);
    }

}
