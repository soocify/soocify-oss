import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Put the inbox under the permission system.
 *
 * Without these rows the inbox endpoints would be open to anyone signed in, and
 * the page would be invisible to organizations whose roles are edited (the
 * sidebar is filtered against what a role may see).
 *
 * The grants mirror the seed defaults: admins and managers run the inbox,
 * creators read and reply, viewers only read. Organizations that have made their
 * own roles get the same starting point, which they can then edit.
 */
export class AddInboxPermissions1775508000000 implements MigrationInterface {
  name = 'AddInboxPermissions1775508000000';

  /** role → the inbox actions it gets by default. */
  private static readonly DEFAULTS: Record<string, string[]> = {
    super_admin: ['read', 'reply', 'manage'],
    admin: ['read', 'reply', 'manage'],
    manager: ['read', 'reply', 'manage'],
    content_creator: ['read', 'reply'],
    viewer: ['read'],
  };

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "permissions" ("resource", "action", "name", "category", "description", "is_active")
      SELECT v.resource, v.action, v.name, v.category, v.description, true
      FROM (VALUES
        ('inbox', 'read', 'Read Inbox', 'Content', 'View comments, messages and reviews'),
        ('inbox', 'reply', 'Reply in Inbox', 'Content', 'Reply to conversations from Soocify'),
        ('inbox', 'manage', 'Manage Inbox', 'Content', 'Assign, close and sync conversations')
      ) AS v(resource, action, name, category, description)
      WHERE NOT EXISTS (
        SELECT 1 FROM "permissions" p WHERE p."resource" = v.resource AND p."action" = v.action
      )
    `);

    for (const [role, actions] of Object.entries(AddInboxPermissions1775508000000.DEFAULTS)) {
      // The enum-keyed grants, which are the platform-wide defaults.
      await queryRunner.query(
        `
        INSERT INTO "role_permissions" ("role", "permission_id", "is_granted")
        SELECT $1::"public"."role_permissions_role_enum", p."id", true
        FROM "permissions" p
        WHERE p."resource" = 'inbox' AND p."action" = ANY($2::text[])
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

      // Organizations that already have their own role rows get the same defaults.
      await queryRunner.query(
        `
        INSERT INTO "role_permissions" ("role", "role_id", "organization_id", "permission_id", "is_granted")
        -- roles.base_role is users_role_enum; role_permissions.role is its own
        -- enum, so the value has to go through text to cross between them.
        SELECT r."base_role"::text::"public"."role_permissions_role_enum",
               r."id", r."organization_id", p."id", true
        FROM "roles" r
        CROSS JOIN "permissions" p
        WHERE r."base_role" = $1::"public"."users_role_enum"
          AND p."resource" = 'inbox' AND p."action" = ANY($2::text[])
          AND NOT EXISTS (
            SELECT 1 FROM "role_permissions" rp
            WHERE rp."role_id" = r."id" AND rp."permission_id" = p."id"
          )
        ON CONFLICT DO NOTHING
        `,
        [role, actions],
      );

      // And the page itself, for the roles that may read it.
      //
      // Only for roles that already list items. A role with no rows means "nobody
      // configured this one", and the sidebar falls back to the permission-derived
      // list — so adding the first row here would not add Inbox to that sidebar, it
      // would cut the sidebar down to Inbox alone.
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM "role_permissions"
      WHERE "permission_id" IN (SELECT "id" FROM "permissions" WHERE "resource" = 'inbox')
    `);
    await queryRunner.query(`DELETE FROM "permissions" WHERE "resource" = 'inbox'`);
  }
}
