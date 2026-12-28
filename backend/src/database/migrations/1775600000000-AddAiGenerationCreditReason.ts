import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Teach the credit ledger that AI generation is a reason to spend.
 *
 * TransactionReason gained `ai_generation` in TypeScript, but `reason` is a
 * Postgres enum and the value was never added to the type. Every generation
 * therefore debited the organization and then failed inserting its ledger row —
 * the balance moved with nothing recording why, and the caller got a 500 having
 * already paid for a result it never received.
 *
 * Postgres cannot remove a value from an enum, so `down` is deliberately a
 * no-op rather than a lie.
 */
export class AddAiGenerationCreditReason1775600000000 implements MigrationInterface {
  name = 'AddAiGenerationCreditReason1775600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "credit_transactions_reason_enum" ADD VALUE IF NOT EXISTS 'ai_generation'`,
    );
  }

  public async down(): Promise<void> {
    // Values cannot be dropped from a Postgres enum without rebuilding the type,
    // which would rewrite every credit transaction. Left in place.
  }
}
