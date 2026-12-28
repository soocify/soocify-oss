import { MigrationInterface, QueryRunner } from 'typeorm';

/** A hired creator's application becomes "cancelled" when the job falls through. */
export class AddCancelledApplicationStatus1775771000000 implements MigrationInterface {
  name = 'AddCancelledApplicationStatus1775771000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."brief_applications_status_enum" ADD VALUE IF NOT EXISTS 'cancelled'`,
    );
  }

  // Postgres cannot drop an enum value; leaving it unused is harmless.
  public async down(): Promise<void> {}
}
