import { MigrationInterface, QueryRunner } from 'typeorm';

/** Progress of "import past emails since …" per mailbox. */
export class InboxEmailHistoryImport1775800400000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "inbox_email_accounts" ADD COLUMN IF NOT EXISTS "history_import" jsonb`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "inbox_email_accounts" DROP COLUMN IF EXISTS "history_import"`);
  }
}
