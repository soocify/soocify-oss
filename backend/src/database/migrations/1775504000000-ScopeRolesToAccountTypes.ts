import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Scope role templates to a list of account types instead of a single one.
 *
 * `applies_to` could say "agency only" but not "everyone except a creator",
 * which is what a solo workspace needs: a creator is the whole team, so an
 * approval chain (Manager) and an external-client seat make no sense there.
 * A jsonb list says both, and matches how sidebar_items already scopes rows.
 * Null still means "every account type".
 */
export class ScopeRolesToAccountTypes1775504000000 implements MigrationInterface {
  name = 'ScopeRolesToAccountTypes1775504000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "roles" ADD COLUMN IF NOT EXISTS "applies_to_account_types" jsonb
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "roles"."applies_to_account_types" IS
        'Account types this role is offered to. Null means all of them.'
    `);

    // Carry the old single-value column over.
    await queryRunner.query(`
      UPDATE "roles"
      SET "applies_to_account_types" = jsonb_build_array("applies_to")
      WHERE "applies_to" IS NOT NULL
    `);

    // A creator workspace is one person: no approval chain, no client seat.
    await queryRunner.query(`
      UPDATE "roles"
      SET "applies_to_account_types" = '["company", "agency"]'::jsonb
      WHERE "slug" = 'manager'
    `);

    // Remove the roles that no longer apply, but never strip a role someone holds.
    await queryRunner.query(`
      DELETE FROM "roles" r
      USING "organizations" o
      WHERE r."organization_id" = o."id"
        AND r."applies_to_account_types" IS NOT NULL
        AND NOT (r."applies_to_account_types" @> to_jsonb(o."account_type"::text))
        AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."role_id" = r."id")
    `);

    await queryRunner.query(`ALTER TABLE "roles" DROP COLUMN IF EXISTS "applies_to"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "roles" ADD COLUMN IF NOT EXISTS "applies_to" character varying(20)
    `);
    await queryRunner.query(`
      UPDATE "roles"
      SET "applies_to" = "applies_to_account_types" ->> 0
      WHERE "applies_to_account_types" IS NOT NULL
        AND jsonb_array_length("applies_to_account_types") = 1
    `);
    await queryRunner.query(`ALTER TABLE "roles" DROP COLUMN IF EXISTS "applies_to_account_types"`);
  }
}
