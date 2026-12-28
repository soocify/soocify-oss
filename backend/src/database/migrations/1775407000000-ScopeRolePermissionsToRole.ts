import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Let two roles share a base_role without colliding.
 *
 * role_permissions was unique on (role, permission_id, organization_id), which held while
 * "role" was an enum and an organization had exactly one role per value. With custom
 * roles that is no longer true: a customer's "Social Editor" based on content_creator
 * grants the same permissions as their built-in "Content Creator", and the insert failed.
 *
 * Replaced by two partial indexes so each form keeps the uniqueness that suits it:
 * role-scoped rows are unique per role, and the legacy enum-keyed rows are left exactly
 * as they were.
 */
export class ScopeRolePermissionsToRole1775407000000 implements MigrationInterface {
  name = 'ScopeRolePermissionsToRole1775407000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "role_permissions"
        DROP CONSTRAINT IF EXISTS "UQ_621253bab96600d30142056f52d"
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_role_permissions_by_role"
        ON "role_permissions" ("role_id", "permission_id")
        WHERE "role_id" IS NOT NULL
    `);

    // The original rule, kept for rows that predate role_id.
    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_role_permissions_legacy"
        ON "role_permissions" ("role", "permission_id", "organization_id")
        WHERE "role_id" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_role_permissions_by_role"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_role_permissions_legacy"`);
    await queryRunner.query(`
      ALTER TABLE "role_permissions"
        ADD CONSTRAINT "UQ_621253bab96600d30142056f52d"
        UNIQUE ("role", "permission_id", "organization_id")
    `);
  }
}
