import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Short links with click counts, UTM defaults, and a first comment per post.
 *
 * Three small things that every scheduler has and this one did not: a link that
 * counts its clicks, campaign parameters applied without anyone typing them, and
 * somewhere to put the link so it does not eat the caption — Instagram and
 * LinkedIn reach both suffer when a URL sits in the post itself.
 */
export class CreateLinksAndFirstComment1775519000000 implements MigrationInterface {
  name = 'CreateLinksAndFirstComment1775519000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "short_links" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "code" character varying(32) NOT NULL,
        "target_url" text NOT NULL,
        "original_url" text,
        "post_id" uuid,
        "label" character varying(255),
        "click_count" integer NOT NULL DEFAULT 0,
        "last_clicked_at" TIMESTAMP WITH TIME ZONE,
        "is_active" boolean NOT NULL DEFAULT true,
        "created_by_id" uuid,
        CONSTRAINT "PK_short_links" PRIMARY KEY ("id"),
        CONSTRAINT "uq_short_links_code" UNIQUE ("code"),
        CONSTRAINT "fk_short_links_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_short_links_post" FOREIGN KEY ("post_id")
          REFERENCES "posts"("id") ON DELETE SET NULL,
        CONSTRAINT "fk_short_links_creator" FOREIGN KEY ("created_by_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_short_links_organization"
      ON "short_links" ("organization_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "link_settings" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "auto_shorten" boolean NOT NULL DEFAULT false,
        "auto_utm" boolean NOT NULL DEFAULT false,
        "utm_source" character varying(120),
        "utm_medium" character varying(120),
        "utm_campaign" character varying(120),
        "utm_content" character varying(120),
        "utm_term" character varying(120),
        CONSTRAINT "PK_link_settings" PRIMARY KEY ("id"),
        CONSTRAINT "uq_link_settings_organization" UNIQUE ("organization_id"),
        CONSTRAINT "fk_link_settings_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "first_comment" text
    `);

    await queryRunner.query(`
      INSERT INTO "permissions" ("resource", "action", "name", "category", "description", "is_active")
      SELECT v.resource, v.action, v.name, v.category, v.description, true
      FROM (VALUES
        ('links', 'read', 'Read Links', 'Content', 'View short links and their click counts'),
        ('links', 'write', 'Create Links', 'Content', 'Create short links'),
        ('links', 'update', 'Update Links', 'Content', 'Edit short links and link settings'),
        ('links', 'delete', 'Delete Links', 'Content', 'Delete short links')
      ) AS v(resource, action, name, category, description)
      WHERE NOT EXISTS (
        SELECT 1 FROM "permissions" p WHERE p."resource" = v.resource AND p."action" = v.action
      )
    `);

    // Same defaults as the rest of the content resources: admins and managers run
    // it, creators make links, viewers look.
    const defaults: Record<string, string[]> = {
      super_admin: ['read', 'write', 'update', 'delete'],
      admin: ['read', 'write', 'update', 'delete'],
      manager: ['read', 'write', 'update', 'delete'],
      content_creator: ['read', 'write'],
      viewer: ['read'],
    };

    for (const [role, actions] of Object.entries(defaults)) {
      await queryRunner.query(
        `
        INSERT INTO "role_permissions" ("role", "permission_id", "is_granted")
        SELECT $1::"public"."role_permissions_role_enum", p."id", true
        FROM "permissions" p
        WHERE p."resource" = 'links' AND p."action" = ANY($2::text[])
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
          AND p."resource" = 'links' AND p."action" = ANY($2::text[])
          AND NOT EXISTS (
            SELECT 1 FROM "role_permissions" rp
            WHERE rp."role_id" = r."id" AND rp."permission_id" = p."id"
          )
        ON CONFLICT DO NOTHING
        `,
        [role, actions],
      );
    }

    await queryRunner.query(`
      INSERT INTO "sidebar_items" ("label", "path", "icon_name", "sort_order", "is_visible", "is_divider", "allowed_account_types", "required_permission")
      SELECT 'Links', '/links', 'Link', 65, true, false,
             '["platform", "company", "agency", "creator"]'::jsonb, 'links:read'
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/links')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/links'`);
    await queryRunner.query(`
      DELETE FROM "role_permissions"
      WHERE "permission_id" IN (SELECT "id" FROM "permissions" WHERE "resource" = 'links')
    `);
    await queryRunner.query(`DELETE FROM "permissions" WHERE "resource" = 'links'`);
    await queryRunner.query(`ALTER TABLE "posts" DROP COLUMN IF EXISTS "first_comment"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "link_settings"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "short_links"`);
  }
}
