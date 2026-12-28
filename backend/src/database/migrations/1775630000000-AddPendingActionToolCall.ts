import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tie a proposed action back to the tool call that raised it.
 *
 * Without the link, confirming an action could not update the transcript: the
 * "waiting for your decision" line stayed frozen for ever, so approving looked
 * exactly like doing nothing. The id is what lets the outcome be written back
 * into the conversation the model can see.
 */
export class AddPendingActionToolCall1775630000000 implements MigrationInterface {
  name = 'AddPendingActionToolCall1775630000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "ai_pending_actions"
        ADD COLUMN IF NOT EXISTS "tool_call_id" character varying(80)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "ai_pending_actions" DROP COLUMN IF EXISTS "tool_call_id"
    `);
  }
}
