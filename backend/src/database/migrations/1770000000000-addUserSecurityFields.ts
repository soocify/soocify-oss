import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddUserSecurityFields1770000000000 implements MigrationInterface {
  name = 'AddUserSecurityFields1770000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "two_factor_enabled" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "two_factor_secret" text`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "two_factor_recovery_codes" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "session_timeout_minutes" integer NOT NULL DEFAULT 30`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "session_timeout_minutes"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "two_factor_recovery_codes"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "two_factor_secret"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "two_factor_enabled"`);
  }
}
