import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Viewers read analytics again.
 *
 * A short-lived migration took analytics:read away from the Viewer role, but the
 * dashboard and post figures a viewer sees need it, so it is put back: on the
 * default role and on every organization's built-in Viewer role. Only what is
 * missing is added, so this is a no-op wherever the permission was never removed.
 * (The Analytics tab is kept out of a viewer's sidebar in the frontend instead.)
 */
export class RestoreViewerAnalytics1775761000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            INSERT INTO "role_permissions" ("role", "permission_id", "is_granted")
            SELECT 'viewer', p."id", true FROM "permissions" p
            WHERE p."resource" = 'analytics' AND p."action" = 'read'
              AND NOT EXISTS (
                SELECT 1 FROM "role_permissions" rp
                WHERE rp."permission_id" = p."id" AND rp."role" = 'viewer'
                  AND rp."role_id" IS NULL AND rp."organization_id" IS NULL
              )
        `);
        await queryRunner.query(`
            INSERT INTO "role_permissions" ("role", "role_id", "organization_id", "permission_id", "is_granted")
            SELECT 'viewer', r."id", r."organization_id", p."id", true
            FROM "roles" r CROSS JOIN "permissions" p
            WHERE r."base_role" = 'viewer' AND r."is_system" = true
              AND p."resource" = 'analytics' AND p."action" = 'read'
              AND NOT EXISTS (
                SELECT 1 FROM "role_permissions" rp WHERE rp."role_id" = r."id" AND rp."permission_id" = p."id"
              )
        `);
    }

    public async down(): Promise<void> {
        // Nothing to undo: these rows are the role's normal defaults.
    }

}
