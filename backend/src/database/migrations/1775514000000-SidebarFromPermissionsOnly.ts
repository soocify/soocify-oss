import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Make the sidebar follow permissions, and nothing else.
 *
 * Three mechanisms were deciding what someone saw: the per-role sidebar list, a hardcoded
 * `allowed_roles` array on each item, and a `required_permission` that was sometimes
 * absent and sometimes wrong. They disagreed — Competitors appeared for a Content Creator
 * because it checked `analytics:read`, and Settings appeared because it checked nothing —
 * so ticking permission boxes in the role editor changed nothing.
 *
 * Now one rule: an item is shown when the role holds its permission.
 *
 * Two things this needs first, or people lose menu entries they should keep:
 *  - Competitors had no permission of its own, so one is created and granted to the roles
 *    that already reached it through analytics.
 *  - Inbox had none either, and is given the inbox:read that already exists.
 *
 * Settings stays open on purpose. That page is personal — notifications, security,
 * appearance — so gating it on `settings:read`, which only administrators hold, would
 * take their own preferences away from everybody else.
 */
export class SidebarFromPermissionsOnly1775514000000 implements MigrationInterface {
  name = 'SidebarFromPermissionsOnly1775514000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ---- Competitors becomes a resource in its own right ----
    await queryRunner.query(`
      INSERT INTO "permissions" ("resource", "action", "name", "description", "category", "is_active")
      SELECT 'competitors', a.action, a.name, a.description, 'Reports', true
      FROM (VALUES
        ('read', 'Read Competitors', 'View tracked competitors and their metrics'),
        ('write', 'Write Competitors', 'Add a competitor to track'),
        ('update', 'Update Competitors', 'Change a competitor or its refresh schedule'),
        ('delete', 'Delete Competitors', 'Stop tracking a competitor')
      ) AS a(action, name, description)
      WHERE NOT EXISTS (
        SELECT 1 FROM "permissions" p WHERE p."resource" = 'competitors' AND p."action" = a.action
      )
    `);

    // Everyone who could reach Competitors through analytics:read keeps reading it.
    await queryRunner.query(`
      INSERT INTO "role_permissions" ("role", "permission_id", "organization_id", "is_granted")
      SELECT DISTINCT rp."role", p."id", NULL::uuid, true
      FROM "role_permissions" rp
      JOIN "permissions" ap ON ap."id" = rp."permission_id"
        AND ap."resource" = 'analytics' AND ap."action" = 'read'
      JOIN "permissions" p ON p."resource" = 'competitors' AND p."action" = 'read'
      WHERE rp."role_id" IS NULL AND rp."organization_id" IS NULL AND rp."is_granted"
      ON CONFLICT DO NOTHING
    `);

    // Managing them follows analytics:write, which is the same set who could change things.
    await queryRunner.query(`
      INSERT INTO "role_permissions" ("role", "permission_id", "organization_id", "is_granted")
      SELECT DISTINCT rp."role", p."id", NULL::uuid, true
      FROM "role_permissions" rp
      JOIN "permissions" ap ON ap."id" = rp."permission_id"
        AND ap."resource" = 'analytics' AND ap."action" = 'write'
      JOIN "permissions" p ON p."resource" = 'competitors' AND p."action" IN ('write', 'update', 'delete')
      WHERE rp."role_id" IS NULL AND rp."organization_id" IS NULL AND rp."is_granted"
      ON CONFLICT DO NOTHING
    `);

    // Copy the new defaults onto every organization's own roles, so nobody's existing
    // role silently lacks them.
    await queryRunner.query(`
      INSERT INTO "role_permissions" ("role", "permission_id", "organization_id", "is_granted", "role_id")
      SELECT rp."role", rp."permission_id", r."organization_id", true, r."id"
      FROM "role_permissions" rp
      JOIN "permissions" p ON p."id" = rp."permission_id" AND p."resource" = 'competitors'
      JOIN "roles" r ON r."base_role"::text = rp."role"::text AND r."organization_id" IS NOT NULL
      WHERE rp."role_id" IS NULL AND rp."organization_id" IS NULL AND rp."is_granted"
      ON CONFLICT DO NOTHING
    `);

    // ---- Each item gates on the permission it is actually about ----
    await queryRunner.query(`
      UPDATE "sidebar_items" SET "required_permission" = 'competitors:read' WHERE "path" = '/competitors'
    `);

    await queryRunner.query(`
      UPDATE "sidebar_items" SET "required_permission" = 'inbox:read' WHERE "path" = '/inbox'
    `);

    // ---- The enum list stops being consulted ----
    //
    // Cleared rather than dropped: the column is read by nothing after this, and keeping
    // stale role names in it would invite somebody to trust it again.
    // Emptied rather than nulled: the column is NOT NULL, and an empty list already
    // means "no role restriction" everywhere it is read.
    await queryRunner.query(`UPDATE "sidebar_items" SET "allowed_roles" = '[]'::jsonb`);

    // ---- The per-role sidebar list goes ----
    await queryRunner.query(`DROP TABLE IF EXISTS "role_sidebar_items"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sidebar_items" SET "required_permission" = 'analytics:read' WHERE "path" = '/competitors'
    `);
    await queryRunner.query(`
      UPDATE "sidebar_items" SET "required_permission" = NULL WHERE "path" = '/inbox'
    `);
    await queryRunner.query(`
      DELETE FROM "role_permissions" WHERE "permission_id" IN (
        SELECT "id" FROM "permissions" WHERE "resource" = 'competitors'
      )
    `);
    await queryRunner.query(`DELETE FROM "permissions" WHERE "resource" = 'competitors'`);
  }
}
