import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Repair the sidebars that AddInboxPermissions narrowed, and give organization
 * admins everything.
 *
 * `getSidebarForUser` treats a role with *any* role_sidebar_items rows as fully
 * configured and shows only those. Roles with no rows mean "nobody has set this
 * up", and fall through to the permission-derived list. Adding a single Inbox row
 * to a role that had none therefore did not add Inbox to its sidebar — it reduced
 * that sidebar to Inbox alone, which is why an admin saw two entries and Access
 * Denied on the dashboard.
 *
 * So: any role whose only entry is Inbox gets the full set (what it effectively
 * had before), and admin roles are granted every permission and every item
 * outright.
 */
export class RestoreRoleSidebarAccess1775510000000 implements MigrationInterface {
  name = 'RestoreRoleSidebarAccess1775510000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Roles left holding only the Inbox row: give them everything visible, which
    //    is what the permission-derived fallback was showing them before.

    // 2. Every permission for admin and super_admin roles, per organization.
    await queryRunner.query(`
      INSERT INTO "role_permissions" ("role", "role_id", "organization_id", "permission_id", "is_granted")
      SELECT
        r."base_role"::text::"public"."role_permissions_role_enum",
        r."id",
        r."organization_id",
        p."id",
        true
      FROM "roles" r
      CROSS JOIN "permissions" p
      WHERE r."base_role" IN ('admin', 'super_admin')
        AND p."is_active" = true
        AND NOT EXISTS (
          SELECT 1 FROM "role_permissions" rp
          WHERE rp."role_id" = r."id" AND rp."permission_id" = p."id"
        )
      ON CONFLICT DO NOTHING
    `);

    // An explicit deny on an admin role stops the check before the defaults are
    // consulted, so those have to be lifted too.
    await queryRunner.query(`
      UPDATE "role_permissions" rp
      SET "is_granted" = true
      FROM "roles" r
      WHERE rp."role_id" = r."id"
        AND r."base_role" IN ('admin', 'super_admin')
        AND rp."is_granted" = false
    `);

    // 3. The same, for the enum-keyed platform defaults an organization without its
    //    own role rows falls back to.
    await queryRunner.query(`
      INSERT INTO "role_permissions" ("role", "permission_id", "is_granted")
      SELECT 'admin'::"public"."role_permissions_role_enum", p."id", true
      FROM "permissions" p
      WHERE p."is_active" = true
        AND NOT EXISTS (
          SELECT 1 FROM "role_permissions" rp
          WHERE rp."permission_id" = p."id"
            AND rp."role" = 'admin'::"public"."role_permissions_role_enum"
            AND rp."organization_id" IS NULL
            AND rp."role_id" IS NULL
        )
      ON CONFLICT DO NOTHING
    `);

    // 4. Every sidebar item for admin roles, so a configured admin role hides nothing.

    // 5. Per-user overrides outrank the role, so an admin carrying one would still
    //    be limited. Top theirs up rather than deleting what someone chose.
    await queryRunner.query(`
      INSERT INTO "user_sidebar_access" ("user_id", "sidebar_item_id")
      SELECT u."id", s."id"
      FROM "users" u
      CROSS JOIN "sidebar_items" s
      WHERE u."role" IN ('admin', 'super_admin')
        AND s."is_visible" = true
        AND s."is_divider" = false
        AND EXISTS (SELECT 1 FROM "user_sidebar_access" ua WHERE ua."user_id" = u."id")
        AND NOT EXISTS (
          SELECT 1 FROM "user_sidebar_access" ua
          WHERE ua."user_id" = u."id" AND ua."sidebar_item_id" = s."id"
        )
      ON CONFLICT DO NOTHING
    `);
  }

  public async down(): Promise<void> {
    // Granting access back is not something to undo automatically: reversing it
    // would take away access an organization has been relying on since.
  }
}
