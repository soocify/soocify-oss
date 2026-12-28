import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * API keys and outbound webhooks.
 *
 * The two halves of letting other software work with Soocify: a key so something
 * can call in, and an endpoint so events can be pushed out as they happen —
 * enough for Zapier, Make, or a script somebody writes on a Friday.
 *
 * Keys are stored as a SHA-256 hash and shown once. That is not a UX choice; a
 * database that leaks should not hand over working credentials.
 */
export class CreateDeveloperAccess1775521000000 implements MigrationInterface {
  name = 'CreateDeveloperAccess1775521000000';

  /**
   * Deliberately narrow: a key can do everything a person could, so handing out
   * keys is an owner-level act. Managers can look at what exists without being
   * able to mint one.
   */
  private static readonly DEFAULTS: Record<string, string[]> = {
    super_admin: ['read', 'manage'],
    admin: ['read', 'manage'],
    manager: ['read'],
  };

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "api_keys" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "name" character varying(120) NOT NULL,
        "key_hash" character varying(64) NOT NULL,
        "key_prefix" character varying(16) NOT NULL,
        "scopes" text[] NOT NULL DEFAULT '{}',
        "is_active" boolean NOT NULL DEFAULT true,
        "last_used_at" TIMESTAMP WITH TIME ZONE,
        "expires_at" TIMESTAMP WITH TIME ZONE,
        "created_by_id" uuid,
        CONSTRAINT "PK_api_keys" PRIMARY KEY ("id"),
        CONSTRAINT "uq_api_keys_hash" UNIQUE ("key_hash"),
        CONSTRAINT "fk_api_keys_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_api_keys_creator" FOREIGN KEY ("created_by_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_api_keys_organization" ON "api_keys" ("organization_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_api_keys_hash" ON "api_keys" ("key_hash")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "webhook_endpoints" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "url" text NOT NULL,
        "description" character varying(120),
        "events" text[] NOT NULL DEFAULT '{}',
        "secret" character varying(64) NOT NULL,
        "is_active" boolean NOT NULL DEFAULT true,
        "last_delivery_at" TIMESTAMP WITH TIME ZONE,
        "last_error" text,
        "failure_count" integer NOT NULL DEFAULT 0,
        "delivery_count" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_webhook_endpoints" PRIMARY KEY ("id"),
        CONSTRAINT "fk_webhook_endpoints_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_webhook_endpoints_organization"
      ON "webhook_endpoints" ("organization_id")
    `);

    await queryRunner.query(`
      INSERT INTO "permissions" ("resource", "action", "name", "category", "description", "is_active")
      SELECT v.resource, v.action, v.name, v.category, v.description, true
      FROM (VALUES
        ('developer', 'read', 'Read API Access', 'Administration', 'View API keys and webhook endpoints'),
        ('developer', 'manage', 'Manage API Access', 'Administration', 'Create and revoke API keys and webhooks')
      ) AS v(resource, action, name, category, description)
      WHERE NOT EXISTS (
        SELECT 1 FROM "permissions" p WHERE p."resource" = v.resource AND p."action" = v.action
      )
    `);

    for (const [role, actions] of Object.entries(CreateDeveloperAccess1775521000000.DEFAULTS)) {
      await queryRunner.query(
        `
        INSERT INTO "role_permissions" ("role", "permission_id", "is_granted")
        SELECT $1::"public"."role_permissions_role_enum", p."id", true
        FROM "permissions" p
        WHERE p."resource" = 'developer' AND p."action" = ANY($2::text[])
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
          AND p."resource" = 'developer' AND p."action" = ANY($2::text[])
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
      SELECT 'Developer', '/developer', 'Code', 125, true, false,
             '["platform", "company", "agency", "creator"]'::jsonb, 'developer:read'
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/developer')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/developer'`);
    await queryRunner.query(`
      DELETE FROM "role_permissions"
      WHERE "permission_id" IN (SELECT "id" FROM "permissions" WHERE "resource" = 'developer')
    `);
    await queryRunner.query(`DELETE FROM "permissions" WHERE "resource" = 'developer'`);
    await queryRunner.query(`DROP TABLE IF EXISTS "webhook_endpoints"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "api_keys"`);
  }
}
