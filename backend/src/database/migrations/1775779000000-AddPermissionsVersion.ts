import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A counter bumped on every permissions change, per account and per organization.
 * /auth/me returns both, so a client can tell its cached permissions are stale even
 * when it missed the realtime `permissions:updated` push.
 */
export class AddPermissionsVersion1775779000000 implements MigrationInterface {
  name = 'AddPermissionsVersion1775779000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "permissions_version" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "permissions_version" integer NOT NULL DEFAULT 0`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "organizations" DROP COLUMN IF EXISTS "permissions_version"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "permissions_version"`);
  }
}
