import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Optimize role_permissions table with composite indexes for faster permission lookups.
 * This fixes slow sidebar loading on login by reducing database queries from 3 to 1.
 */
export class OptimizeRolePermissionsIndexes1775741000000 implements MigrationInterface {
  name = 'OptimizeRolePermissionsIndexes1775741000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Index for isGranted column (frequently filtered)
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_role_permissions_is_granted" ON "role_permissions" ("is_granted")`,
    );

    // Composite index for the most common query: role + organizationId + isGranted
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_role_permissions_role_org_granted" ON "role_permissions" ("role", "organization_id", "is_granted")`,
    );

    // Composite index for custom roles: roleId + isGranted
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_role_permissions_role_id_granted" ON "role_permissions" ("role_id", "is_granted")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_role_permissions_role_id_granted"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_role_permissions_role_org_granted"`,
    );

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_role_permissions_is_granted"`,
    );
  }
}
