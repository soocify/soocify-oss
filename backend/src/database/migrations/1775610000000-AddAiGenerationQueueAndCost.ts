import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Make generations queueable, and record what each one cost us.
 *
 * Generation ran inside the HTTP request, which meant a 45-second image tied up
 * a connection and a video could never work at all. `status` is already a plain
 * varchar, so queued and running need no type change — only somewhere to record
 * when work started, how many times it has been attempted, and the provider's
 * own job id for the asynchronous APIs that return one.
 *
 * `cost_usd` is stored rather than derived: provider prices change, and a cost
 * recomputed next year against next year's rates is not what the generation
 * actually cost.
 */
export class AddAiGenerationQueueAndCost1775610000000 implements MigrationInterface {
  name = 'AddAiGenerationQueueAndCost1775610000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "ai_generations"
        ADD COLUMN IF NOT EXISTS "cost_usd" numeric(12,6),
        ADD COLUMN IF NOT EXISTS "started_at" TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS "finished_at" TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS "attempts" integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "provider_job_id" character varying(120)
    `);

    // The worker's own lookup: oldest queued work first.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_ai_generations_status_created"
        ON "ai_generations" ("status", "created_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_ai_generations_status_created"`);
    await queryRunner.query(`
      ALTER TABLE "ai_generations"
        DROP COLUMN IF EXISTS "provider_job_id",
        DROP COLUMN IF EXISTS "attempts",
        DROP COLUMN IF EXISTS "finished_at",
        DROP COLUMN IF EXISTS "started_at",
        DROP COLUMN IF EXISTS "cost_usd"
    `);
  }
}
