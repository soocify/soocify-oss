import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stop offering the Client role to organizations that have no clients.
 *
 * "Client" exists so an agency can give an external brand limited sight of their own
 * work. A company account has no clients, so the role is noise at best and a way to
 * mis-assign someone at worst.
 *
 * Expressed as a column on the template rather than a slug check in code, so the rule is
 * visible in the data and a future role can be scoped the same way without another
 * migration. Null means "every account type", which is what the other five are.
 */
export class RestrictClientRoleToAgencies1775408000000 implements MigrationInterface {
  name = 'RestrictClientRoleToAgencies1775408000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "roles" ADD COLUMN "applies_to" character varying(20)
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "roles"."applies_to" IS
        'Account type this role is offered to. Null means all of them.'
    `);

    await queryRunner.query(`
      UPDATE "roles" SET "applies_to" = 'agency'
      WHERE "slug" = 'client'
    `);

    // Remove it where it was seeded but does not apply. Guarded on nobody holding it, so
    // this can never strip someone of their role — if an account somehow has a holder,
    // the row stays and can be dealt with by hand.
    await queryRunner.query(`
      DELETE FROM "roles" r
      USING "organizations" o
      WHERE r."organization_id" = o."id"
        AND r."slug" = 'client'
        AND o."account_type" <> 'agency'
        AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."role_id" = r."id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "roles" DROP COLUMN "applies_to"`);
  }
}
