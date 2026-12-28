import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tools this organization has decided it no longer wants to be asked about.
 *
 * Confirming every action is the right default and the wrong steady state: once
 * somebody has approved the same kind of thing several times, the prompt stops
 * being a decision and becomes a reflex, which is worse than not asking — a
 * reflex approves the one that mattered too.
 *
 * Per tool rather than all-or-nothing, so drafting can be waved through while
 * anything that spends or schedules still stops and asks.
 */
export class AddAutoApproveTools1775640000000 implements MigrationInterface {
  name = 'AddAutoApproveTools1775640000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "ai_content_profiles"
        ADD COLUMN IF NOT EXISTS "auto_approve_tools" jsonb NOT NULL DEFAULT '[]'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "ai_content_profiles" DROP COLUMN IF EXISTS "auto_approve_tools"
    `);
  }
}
