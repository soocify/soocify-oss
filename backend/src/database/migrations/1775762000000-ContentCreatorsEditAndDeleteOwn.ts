import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Content Creators can edit any planned content and delete their own work.
 *
 * Grants posts:delete, calendar:update and calendar:delete to the Content Creator
 * role: the default rows and every organization's built-in Content Creator role.
 * "Their own" is enforced by the services, which compare the post or plan's creator
 * with the person deleting it.
 *
 * Not posts:publish. Holding it exempts someone from approval entirely; publishing
 * now is allowed instead while the workspace has approvals off.
 */
const GRANTS: Array<[string, string]> = [
    ['posts', 'delete'],
    ['calendar', 'update'],
    ['calendar', 'delete'],
];

export class ContentCreatorsEditAndDeleteOwn1775762000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const [resource, action] of GRANTS) {
            await queryRunner.query(
                `INSERT INTO "role_permissions" ("role", "permission_id", "is_granted")
                 SELECT 'content_creator', p."id", true FROM "permissions" p
                 WHERE p."resource" = $1 AND p."action" = $2
                   AND NOT EXISTS (
                     SELECT 1 FROM "role_permissions" rp
                     WHERE rp."permission_id" = p."id" AND rp."role" = 'content_creator'
                       AND rp."role_id" IS NULL AND rp."organization_id" IS NULL
                   )`,
                [resource, action],
            );
            await queryRunner.query(
                `INSERT INTO "role_permissions" ("role", "role_id", "organization_id", "permission_id", "is_granted")
                 SELECT 'content_creator', r."id", r."organization_id", p."id", true
                 FROM "roles" r CROSS JOIN "permissions" p
                 WHERE r."base_role" = 'content_creator' AND r."is_system" = true
                   AND p."resource" = $1 AND p."action" = $2
                   AND NOT EXISTS (
                     SELECT 1 FROM "role_permissions" rp WHERE rp."role_id" = r."id" AND rp."permission_id" = p."id"
                   )`,
                [resource, action],
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const [resource, action] of GRANTS) {
            await queryRunner.query(
                `DELETE FROM "role_permissions" rp USING "permissions" p
                 WHERE rp."permission_id" = p."id" AND p."resource" = $1 AND p."action" = $2
                   AND (
                     (rp."role" = 'content_creator' AND rp."role_id" IS NULL AND rp."organization_id" IS NULL)
                     OR rp."role_id" IN (SELECT "id" FROM "roles" WHERE "base_role" = 'content_creator' AND "is_system" = true)
                   )`,
                [resource, action],
            );
        }
    }

}
