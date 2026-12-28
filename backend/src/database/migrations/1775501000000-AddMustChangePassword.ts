import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Flag users who signed in with a system-generated password.
 *
 * An invited user receives a temporary password by email; until they replace it the
 * login response carries this flag and the client keeps them on the change-password
 * step. Existing users chose their own password, so the column defaults to false.
 */
export class AddMustChangePassword1775501000000 implements MigrationInterface {
  name = 'AddMustChangePassword1775501000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
      ADD COLUMN IF NOT EXISTS "must_change_password" boolean NOT NULL DEFAULT false
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "must_change_password"`);
  }
}
