import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Give invitations a deadline.
 *
 * An invited account holds a password we generated and mailed; leaving that usable
 * forever means an old inbox is a permanent way in. The column is null for anyone
 * who chose their own password, so only pending invitations are ever checked.
 */
export class AddInvitationExpiry1775502000000 implements MigrationInterface {
  name = 'AddInvitationExpiry1775502000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
      ADD COLUMN IF NOT EXISTS "invitation_expires_at" TIMESTAMP WITH TIME ZONE
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "invitation_expires_at"`);
  }
}
