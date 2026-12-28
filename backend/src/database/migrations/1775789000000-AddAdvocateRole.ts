import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Give employee advocacy permissions of its own, and a role that holds only them.
 *
 * Advocacy used to borrow `posts:read` to be seen and `posts:write` to be run, so the
 * only way to let an employee reshare was a role that also showed them every post,
 * the analytics and the inbox. Now:
 *
 *  - `advocacy:share`  — reshare company posts from your own LinkedIn. Every built-in
 *                        role has it, so nobody loses the page they had.
 *  - `advocacy:manage` — send posts to the team, confirm and remove advocates. Owner,
 *                        Administrator and Manager, the people who already approve posts.
 *  - "Advocate"        — a built-in role holding `advocacy:share` and nothing else, for
 *                        staff who only reshare. Members holding it take no plan seat.
 *
 * Creators have no team to advocate for, so none of this is offered to them.
 */
export class AddAdvocateRole1775789000000 implements MigrationInterface {
  name = 'AddAdvocateRole1775789000000';

  private static readonly ACCOUNT_TYPES = ['platform', 'company', 'agency'];

  /** base role → the advocacy actions it gets by default. */
  private static readonly DEFAULTS: Record<string, string[]> = {
    super_admin: ['share', 'manage'],
    admin: ['share', 'manage'],
    manager: ['share', 'manage'],
    content_creator: ['share'],
    viewer: ['share'],
  };

  public async up(queryRunner: QueryRunner): Promise<void> {
    const types = JSON.stringify(AddAdvocateRole1775789000000.ACCOUNT_TYPES);

    await queryRunner.query(
      `
      INSERT INTO "permissions" ("resource", "action", "name", "category", "description", "is_active", "applies_to_account_types")
      SELECT v.resource, v.action, v.name, 'Content', v.description, true, $1::jsonb
      FROM (VALUES
        ('advocacy', 'share', 'Share as an Advocate', 'Reshare company posts from your own LinkedIn profile'),
        ('advocacy', 'manage', 'Manage Advocacy', 'Send posts to the team, and confirm or remove advocates')
      ) AS v(resource, action, name, description)
      WHERE NOT EXISTS (
        SELECT 1 FROM "permissions" p WHERE p."resource" = v.resource AND p."action" = v.action
      )
      `,
      [types],
    );

    for (const [role, actions] of Object.entries(AddAdvocateRole1775789000000.DEFAULTS)) {
      // The enum-keyed defaults, which roles seeded later are copied from.
      await queryRunner.query(
        `
        INSERT INTO "role_permissions" ("role", "permission_id", "is_granted")
        SELECT $1::"public"."role_permissions_role_enum", p."id", true
        FROM "permissions" p
        WHERE p."resource" = 'advocacy' AND p."action" = ANY($2::text[])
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

      // Every existing role of that base, custom ones included, in organizations that
      // have advocacy at all.
      await queryRunner.query(
        `
        INSERT INTO "role_permissions" ("role", "role_id", "organization_id", "permission_id", "is_granted")
        SELECT r."base_role"::text::"public"."role_permissions_role_enum", r."id", r."organization_id", p."id", true
        FROM "roles" r
        JOIN "organizations" o ON o."id" = r."organization_id"
        CROSS JOIN "permissions" p
        WHERE r."base_role" = $1::"public"."users_role_enum"
          AND o."account_type" = ANY($3::text[])
          AND p."resource" = 'advocacy' AND p."action" = ANY($2::text[])
          AND NOT EXISTS (
            SELECT 1 FROM "role_permissions" rp
            WHERE rp."role_id" = r."id" AND rp."permission_id" = p."id"
          )
        ON CONFLICT DO NOTHING
        `,
        [role, actions, AddAdvocateRole1775789000000.ACCOUNT_TYPES],
      );
    }

    // The template, so organizations created from now on get the role.
    await queryRunner.query(
      `
      INSERT INTO "roles" ("organization_id", "name", "slug", "description", "base_role", "is_system", "is_default", "sort_order", "applies_to_account_types")
      SELECT NULL, 'Advocate', 'advocate',
             'Reshares company posts from their own LinkedIn. Sees the Advocacy page only, and takes no seat on the plan.',
             'viewer', true, false, 5, $1::jsonb
      WHERE NOT EXISTS (SELECT 1 FROM "roles" WHERE "organization_id" IS NULL AND "slug" = 'advocate')
      `,
      [types],
    );

    // A copy in every existing organization that has advocacy.
    await queryRunner.query(
      `
      INSERT INTO "roles" ("organization_id", "name", "slug", "description", "base_role", "is_system", "is_default", "sort_order", "applies_to_account_types")
      SELECT o."id", t."name", t."slug", t."description", t."base_role", true, false, t."sort_order", t."applies_to_account_types"
      FROM "organizations" o
      CROSS JOIN "roles" t
      WHERE t."organization_id" IS NULL AND t."slug" = 'advocate'
        AND o."account_type" = ANY($1::text[])
        AND NOT EXISTS (SELECT 1 FROM "roles" r WHERE r."organization_id" = o."id" AND r."slug" = 'advocate')
      `,
      [AddAdvocateRole1775789000000.ACCOUNT_TYPES],
    );

    // Advocate holds advocacy:share and nothing else. Not the Viewer defaults its base
    // role would otherwise bring.
    await queryRunner.query(`
      INSERT INTO "role_permissions" ("role", "role_id", "organization_id", "permission_id", "is_granted")
      SELECT 'viewer'::"public"."role_permissions_role_enum", r."id", r."organization_id", p."id", true
      FROM "roles" r
      JOIN "permissions" p ON p."resource" = 'advocacy' AND p."action" = 'share'
      WHERE r."slug" = 'advocate' AND r."organization_id" IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM "role_permissions" rp WHERE rp."role_id" = r."id" AND rp."permission_id" = p."id"
        )
      ON CONFLICT DO NOTHING
    `);

    // The page follows the new permission instead of posts:read.
    await queryRunner.query(
      `UPDATE "sidebar_items" SET "required_permission" = 'advocacy:share' WHERE "path" = '/advocacy'`,
    );

    // Clients holding cached permissions refetch them.
    await queryRunner.query(
      `UPDATE "organizations" SET "permissions_version" = "permissions_version" + 1 WHERE "account_type" = ANY($1::text[])`,
      [AddAdvocateRole1775789000000.ACCOUNT_TYPES],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "sidebar_items" SET "required_permission" = 'posts:read' WHERE "path" = '/advocacy'`,
    );
    // Anyone still holding an Advocate role goes back to the organization's Viewer.
    await queryRunner.query(`
      UPDATE "organization_members" m
      SET "role_id" = v."id", "role" = 'viewer'
      FROM "roles" a
      JOIN "roles" v ON v."organization_id" = a."organization_id" AND v."slug" = 'viewer'
      WHERE m."role_id" = a."id" AND a."slug" = 'advocate'
    `);
    await queryRunner.query(`
      DELETE FROM "role_permissions"
      WHERE "permission_id" IN (SELECT "id" FROM "permissions" WHERE "resource" = 'advocacy')
         OR "role_id" IN (SELECT "id" FROM "roles" WHERE "slug" = 'advocate')
    `);
    await queryRunner.query(`DELETE FROM "roles" WHERE "slug" = 'advocate'`);
    await queryRunner.query(`DELETE FROM "permissions" WHERE "resource" = 'advocacy'`);
  }
}
