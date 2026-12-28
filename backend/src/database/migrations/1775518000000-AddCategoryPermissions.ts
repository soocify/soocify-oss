import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Put content categories under the permission system, and make the page visible.
 *
 * Both halves matter: the permissions the endpoints check, and the grant that
 * makes the page appear. The sidebar is filtered by each item's
 * `required_permission`, so a page nobody holds the permission for is a page
 * nobody can see — shipping the module without the grants would hide it from
 * everyone.
 */
export class AddCategoryPermissions1775518000000 implements MigrationInterface {
  name = 'AddCategoryPermissions1775518000000';

  /** role → the category actions it gets by default. */
  private static readonly DEFAULTS: Record<string, string[]> = {
    super_admin: ['read', 'write', 'update', 'delete', 'schedule'],
    admin: ['read', 'write', 'update', 'delete', 'schedule'],
    manager: ['read', 'write', 'update', 'delete', 'schedule'],
    // Creators fill the queue; rearranging what it publishes is a manager's call.
    content_creator: ['read', 'write', 'update'],
    viewer: ['read'],
  };

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "permissions" ("resource", "action", "name", "category", "description", "is_active")
      SELECT v.resource, v.action, v.name, v.category, v.description, true
      FROM (VALUES
        ('categories', 'read', 'Read Categories', 'Content', 'View content categories and their queues'),
        ('categories', 'write', 'Create Categories', 'Content', 'Create content categories'),
        ('categories', 'update', 'Update Categories', 'Content', 'Edit categories, posting times and queue order'),
        ('categories', 'delete', 'Delete Categories', 'Content', 'Delete content categories'),
        ('categories', 'schedule', 'Fill Queues', 'Content', 'Fill upcoming category slots on demand')
      ) AS v(resource, action, name, category, description)
      WHERE NOT EXISTS (
        SELECT 1 FROM "permissions" p WHERE p."resource" = v.resource AND p."action" = v.action
      )
    `);

    for (const [role, actions] of Object.entries(AddCategoryPermissions1775518000000.DEFAULTS)) {
      await queryRunner.query(
        `
        INSERT INTO "role_permissions" ("role", "permission_id", "is_granted")
        SELECT $1::"public"."role_permissions_role_enum", p."id", true
        FROM "permissions" p
        WHERE p."resource" = 'categories' AND p."action" = ANY($2::text[])
          AND NOT EXISTS (
            SELECT 1 FROM "role_permissions" rp
            WHERE rp."permission_id" = p."id"
              AND rp."role" = $1::"public"."role_permissions_role_enum"
              AND rp."organization_id" IS NULL
              AND rp."role_id" IS NULL
          )
        ON CONFLICT DO NOTHING
        `,
        [role, actions],
      );

      await queryRunner.query(
        `
        INSERT INTO "role_permissions" ("role", "role_id", "organization_id", "permission_id", "is_granted")
        SELECT
          r."base_role"::text::"public"."role_permissions_role_enum",
          r."id",
          r."organization_id",
          p."id",
          true
        FROM "roles" r
        CROSS JOIN "permissions" p
        WHERE r."base_role" = $1::"public"."users_role_enum"
          AND p."resource" = 'categories' AND p."action" = ANY($2::text[])
          AND NOT EXISTS (
            SELECT 1 FROM "role_permissions" rp
            WHERE rp."role_id" = r."id" AND rp."permission_id" = p."id"
          )
        ON CONFLICT DO NOTHING
        `,
        [role, actions],
      );
    }

    // Visibility follows the permission: the sidebar is filtered by
    // required_permission, so granting categories:read is what puts the page in
    // front of a role.
    await queryRunner.query(`
      UPDATE "sidebar_items" SET "required_permission" = 'categories:read' WHERE "path" = '/categories'
    `);

  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM "role_permissions"
      WHERE "permission_id" IN (SELECT "id" FROM "permissions" WHERE "resource" = 'categories')
    `);
    await queryRunner.query(`DELETE FROM "permissions" WHERE "resource" = 'categories'`);
  }
}
