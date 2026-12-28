import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Roles as data, per organization, without breaking the enum they replace.
 *
 * Until now a role was a value in `users_role_enum`: adding one meant a code change, a
 * migration and a deploy, and every organization got the same six whether they fitted or
 * not. This makes roles rows, so an organization can define its own with its own
 * permissions and its own sidebar.
 *
 * The enum stays. 53 endpoints are guarded by `@Roles(UserRole.X)` and 134 places compare
 * against enum members; removing it in one step would mean rewriting every one of them at
 * the same time as changing how authorization is resolved, with no way to tell which of
 * the two broke anything. So every role — custom ones included — carries a `base_role`:
 * the enum value it behaves as for those coarse checks, while the fine-grained grants come
 * from role_permissions. A custom "Editor" can be based on `content_creator` and still
 * pass every existing guard, then be granted or denied individual permissions on top.
 *
 * `users.role` is likewise left in place and kept in step with the assigned role's
 * base_role, so nothing that reads it today has to change to keep working.
 */
export class CreateOrganizationRoles1775406000000 implements MigrationInterface {
  name = 'CreateOrganizationRoles1775406000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "roles" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid,
        "name" character varying(100) NOT NULL,
        "slug" character varying(100) NOT NULL,
        "description" text,
        "base_role" "users_role_enum" NOT NULL DEFAULT 'viewer',
        "is_system" boolean NOT NULL DEFAULT false,
        "is_default" boolean NOT NULL DEFAULT false,
        "sort_order" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_roles" PRIMARY KEY ("id"),
        CONSTRAINT "FK_roles_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "roles"."base_role" IS
        'The enum value this role behaves as for coarse @Roles() checks. Fine-grained access comes from role_permissions.'
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "roles"."organization_id" IS
        'Null marks a system template, copied into each organization. Organization-owned rows are what users are actually assigned.'
    `);

    // A slug is unique within an organization; templates are unique among themselves.
    // Two partial indexes rather than one, because SQL treats every NULL as distinct and
    // a single index over the nullable column would not hold for templates.
    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_roles_org_slug" ON "roles" ("organization_id", "slug")
        WHERE "organization_id" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_roles_template_slug" ON "roles" ("slug")
        WHERE "organization_id" IS NULL
    `);

    await queryRunner.query(`CREATE INDEX "idx_roles_org" ON "roles" ("organization_id")`);

    // Which sidebar entries a role can see. Distinct from user_sidebar_access, which
    // overrides this for one person; the role is where the default belongs.
    await queryRunner.query(`
      CREATE TABLE "role_sidebar_items" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "role_id" uuid NOT NULL,
        "sidebar_item_id" uuid NOT NULL,
        CONSTRAINT "PK_role_sidebar_items" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_role_sidebar_items" UNIQUE ("role_id", "sidebar_item_id"),
        CONSTRAINT "FK_role_sidebar_items_role" FOREIGN KEY ("role_id")
          REFERENCES "roles"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_role_sidebar_items_item" FOREIGN KEY ("sidebar_item_id")
          REFERENCES "sidebar_items"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      `CREATE INDEX "idx_role_sidebar_items_role" ON "role_sidebar_items" ("role_id")`,
    );

    // Nullable so existing rows, which are keyed by the enum, stay valid. Resolution
    // prefers role_id and falls back to the enum, which is what lets the two coexist.
    await queryRunner.query(`
      ALTER TABLE "role_permissions"
        ADD COLUMN "role_id" uuid,
        ADD CONSTRAINT "FK_role_permissions_role" FOREIGN KEY ("role_id")
          REFERENCES "roles"("id") ON DELETE CASCADE
    `);

    await queryRunner.query(
      `CREATE INDEX "idx_role_permissions_role_id" ON "role_permissions" ("role_id")`,
    );

    await queryRunner.query(`
      ALTER TABLE "users"
        ADD COLUMN "role_id" uuid,
        ADD CONSTRAINT "FK_users_role" FOREIGN KEY ("role_id")
          REFERENCES "roles"("id") ON DELETE SET NULL
    `);

    await queryRunner.query(`CREATE INDEX "idx_users_role_id" ON "users" ("role_id")`);

    // The six existing roles become system templates, described in the terms a customer
    // would use rather than by their enum name.
    await queryRunner.query(`
      INSERT INTO "roles" ("organization_id", "name", "slug", "description", "base_role", "is_system", "is_default", "sort_order")
      VALUES
        (NULL, 'Owner', 'super_admin', 'Full access to everything, including billing and platform settings.', 'super_admin', true, false, 0),
        (NULL, 'Administrator', 'admin', 'Manages the organization, its people and its billing.', 'admin', true, false, 1),
        (NULL, 'Manager', 'manager', 'Runs day-to-day work and approves content.', 'manager', true, false, 2),
        (NULL, 'Content Creator', 'content_creator', 'Creates and schedules content for approval.', 'content_creator', true, false, 3),
        (NULL, 'Viewer', 'viewer', 'Read-only access to content and reports.', 'viewer', true, true, 4),
        (NULL, 'Client', 'client', 'Limited access for an external client reviewing their own work.', 'client', true, false, 5)
    `);

    // Give every existing organization its own copy, so a customer editing "Manager"
    // changes their Manager and nobody else's.
    await queryRunner.query(`
      INSERT INTO "roles" ("organization_id", "name", "slug", "description", "base_role", "is_system", "is_default", "sort_order")
      SELECT o."id", t."name", t."slug", t."description", t."base_role", true, t."is_default", t."sort_order"
      FROM "organizations" o
      CROSS JOIN "roles" t
      WHERE t."organization_id" IS NULL
    `);

    // Point existing users at their organization's copy of the role they already have.
    await queryRunner.query(`
      UPDATE "users" u
      SET "role_id" = r."id"
      FROM "roles" r
      WHERE r."organization_id" = u."organization_id"
        AND r."slug" = u."role"::text
        AND u."role_id" IS NULL
    `);

    // Carry the existing enum-keyed grants onto each organization's copies, so a role's
    // permissions are readable through the new path from the first request.
    await queryRunner.query(`
      INSERT INTO "role_permissions" ("role", "permission_id", "organization_id", "is_granted", "role_id")
      SELECT rp."role", rp."permission_id", r."organization_id", rp."is_granted", r."id"
      FROM "role_permissions" rp
      JOIN "roles" r ON r."slug" = rp."role"::text AND r."organization_id" IS NOT NULL
      WHERE rp."role_id" IS NULL
        AND rp."organization_id" IS NULL
      ON CONFLICT DO NOTHING
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "role_permissions" WHERE "role_id" IS NOT NULL`);
    await queryRunner.query(`ALTER TABLE "users" DROP CONSTRAINT "FK_users_role"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "role_id"`);
    await queryRunner.query(
      `ALTER TABLE "role_permissions" DROP CONSTRAINT "FK_role_permissions_role"`,
    );
    await queryRunner.query(`ALTER TABLE "role_permissions" DROP COLUMN "role_id"`);
    await queryRunner.query(`DROP TABLE "role_sidebar_items"`);
    await queryRunner.query(`DROP TABLE "roles"`);
  }
}
