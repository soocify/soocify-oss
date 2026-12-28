import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Hiring a creator directly, without waiting for them to answer a brief.
 *
 * A direct offer is an engagement the creator has not agreed to yet, so it
 * carries its own description — there is no brief to read it from — and two
 * extra states for the answer.
 */
export class AddDirectOffers1775535000000 implements MigrationInterface {
  name = 'AddDirectOffers1775535000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TYPE "public"."engagements_status_enum" ADD VALUE IF NOT EXISTS 'offered'`);
    await queryRunner.query(`ALTER TYPE "public"."engagements_status_enum" ADD VALUE IF NOT EXISTS 'declined'`);

    await queryRunner.query(`ALTER TABLE "engagements" ADD COLUMN IF NOT EXISTS "title" character varying(160)`);
    await queryRunner.query(`ALTER TABLE "engagements" ADD COLUMN IF NOT EXISTS "scope" text`);
    await queryRunner.query(
      `ALTER TABLE "engagements" ADD COLUMN IF NOT EXISTS "platforms" jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );
    await queryRunner.query(`ALTER TABLE "engagements" ADD COLUMN IF NOT EXISTS "deadline" TIMESTAMP WITH TIME ZONE`);
    await queryRunner.query(`ALTER TABLE "engagements" ADD COLUMN IF NOT EXISTS "offer_message" text`);
    await queryRunner.query(`ALTER TABLE "engagements" ADD COLUMN IF NOT EXISTS "responded_at" TIMESTAMP WITH TIME ZONE`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "engagements" DROP COLUMN IF EXISTS "responded_at"`);
    await queryRunner.query(`ALTER TABLE "engagements" DROP COLUMN IF EXISTS "offer_message"`);
    await queryRunner.query(`ALTER TABLE "engagements" DROP COLUMN IF EXISTS "deadline"`);
    await queryRunner.query(`ALTER TABLE "engagements" DROP COLUMN IF EXISTS "platforms"`);
    await queryRunner.query(`ALTER TABLE "engagements" DROP COLUMN IF EXISTS "scope"`);
    await queryRunner.query(`ALTER TABLE "engagements" DROP COLUMN IF EXISTS "title"`);
    // Postgres cannot drop a value from an enum; 'offered' and 'declined' stay.
  }
}
