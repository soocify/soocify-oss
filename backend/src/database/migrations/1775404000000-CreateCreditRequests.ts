import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Credit top-up requests for markets Stripe does not serve.
 *
 * Organizations in a manual-billing country pay through local rails and then record the
 * payment here; an administrator confirms it and the balance is credited in one auditable
 * step. Everywhere else, credits are bought through Stripe and never touch this table.
 */
export class CreateCreditRequests1775404000000 implements MigrationInterface {
  name = 'CreateCreditRequests1775404000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "credit_requests" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "requested_by" uuid NOT NULL,
        "amount" numeric(10,2) NOT NULL,
        "local_amount" numeric(12,2),
        "local_currency" character varying(3),
        "exchange_rate" numeric(12,4),
        "status" character varying(20) NOT NULL DEFAULT 'pending',
        "reference" text,
        "reviewed_by" uuid,
        "reviewed_at" TIMESTAMP WITH TIME ZONE,
        "review_note" text,
        CONSTRAINT "PK_credit_requests" PRIMARY KEY ("id"),
        CONSTRAINT "FK_credit_requests_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_credit_requests_requester" FOREIGN KEY ("requested_by")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "idx_credit_requests_org" ON "credit_requests" ("organization_id", "created_at" DESC)`,
    );

    // The administrator's queue is "everything still pending", so that is indexed.
    await queryRunner.query(
      `CREATE INDEX "idx_credit_requests_status" ON "credit_requests" ("status")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "credit_requests"`);
  }
}
