import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Client invoice numbers are unique per organization, not across the platform.
 *
 * Each agency numbers its own invoices from INV-YYYYMM-0001, but the column was
 * unique globally — so the second agency to invoice in a month was refused the
 * number it had every right to, and invoice creation failed outright.
 *
 * Existing rows are already globally unique, so they satisfy the narrower
 * constraint without any renumbering.
 */
export class ScopeClientInvoiceNumbersToOrganization1775720000000 implements MigrationInterface {
  name = 'ScopeClientInvoiceNumbersToOrganization1775720000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Found by what it covers rather than by name: it was declared inline, so its
    // name is whatever Postgres chose, and a guessed name that missed would leave
    // the global constraint in place without any error.
    await queryRunner.query(`
      DO $$
      DECLARE c text;
      BEGIN
        FOR c IN
          SELECT con.conname FROM pg_constraint con
          WHERE con.conrelid = 'client_invoices'::regclass
            AND con.contype = 'u'
            AND con.conkey = ARRAY[(
              SELECT attnum FROM pg_attribute
              WHERE attrelid = 'client_invoices'::regclass AND attname = 'invoice_number'
            )]::smallint[]
        LOOP
          EXECUTE format('ALTER TABLE "client_invoices" DROP CONSTRAINT %I', c);
        END LOOP;
      END $$
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_client_invoices_org_number" ON "client_invoices" ("organization_id", "invoice_number")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."uq_client_invoices_org_number"`);
    await queryRunner.query(
      `ALTER TABLE "client_invoices" ADD CONSTRAINT "client_invoices_invoice_number_key" UNIQUE ("invoice_number")`,
    );
  }
}
