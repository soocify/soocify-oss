import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The creator marketplace: profiles, briefs, applications and engagements.
 *
 * Phase one and two of the plan — hiring works end to end, and money is settled
 * between the two parties outside Soocify. The commission rate is stored as a
 * platform setting from the start, at 0%, so the fee is recorded on every
 * engagement and can be switched on later without touching deals already struck.
 */
export class CreateMarketplace1775533000000 implements MigrationInterface {
  name = 'CreateMarketplace1775533000000';

  /** Who gets what, out of the box. Each organization's own roles are updated too. */
  private static readonly GRANTS: Record<string, Record<string, string[]>> = {
    creator_profile: {
      super_admin: ['read', 'update'],
      admin: ['read', 'update'],
      manager: ['read'],
    },
    briefs: {
      super_admin: ['read', 'write'],
      admin: ['read', 'write'],
      manager: ['read', 'write'],
    },
    engagements: {
      super_admin: ['read', 'update'],
      admin: ['read', 'update'],
      manager: ['read', 'update'],
      content_creator: ['read'],
    },
  };

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "creator_profiles" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "headline" character varying(160),
        "bio" text,
        "niches" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "languages" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "base_rate" numeric(12,2),
        "currency" character varying(3) NOT NULL DEFAULT 'USD',
        "portfolio" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "is_listed" boolean NOT NULL DEFAULT false,
        CONSTRAINT "pk_creator_profiles" PRIMARY KEY ("id"),
        CONSTRAINT "fk_creator_profiles_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "idx_creator_profiles_organization" ON "creator_profiles" ("organization_id")`,
    );

    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."briefs_status_enum" AS ENUM ('open', 'filled', 'closed');
      EXCEPTION WHEN duplicate_object THEN NULL; END $$
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "briefs" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "client_id" uuid,
        "title" character varying(160) NOT NULL,
        "deliverables" text NOT NULL,
        "platforms" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "budget_min" numeric(12,2),
        "budget_max" numeric(12,2),
        "currency" character varying(3) NOT NULL DEFAULT 'USD',
        "deadline" TIMESTAMP WITH TIME ZONE,
        "status" "public"."briefs_status_enum" NOT NULL DEFAULT 'open',
        "created_by_user_id" uuid,
        CONSTRAINT "pk_briefs" PRIMARY KEY ("id"),
        CONSTRAINT "fk_briefs_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_briefs_client" FOREIGN KEY ("client_id")
          REFERENCES "clients"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_briefs_organization" ON "briefs" ("organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_briefs_status" ON "briefs" ("status")`,
    );

    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."brief_applications_status_enum" AS ENUM
          ('applied', 'shortlisted', 'accepted', 'declined', 'withdrawn');
      EXCEPTION WHEN duplicate_object THEN NULL; END $$
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "brief_applications" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "brief_id" uuid NOT NULL,
        "creator_organization_id" uuid NOT NULL,
        "message" text,
        "quoted_price" numeric(12,2) NOT NULL,
        "currency" character varying(3) NOT NULL DEFAULT 'USD',
        "status" "public"."brief_applications_status_enum" NOT NULL DEFAULT 'applied',
        CONSTRAINT "pk_brief_applications" PRIMARY KEY ("id"),
        CONSTRAINT "uq_brief_application" UNIQUE ("brief_id", "creator_organization_id"),
        CONSTRAINT "fk_brief_applications_brief" FOREIGN KEY ("brief_id")
          REFERENCES "briefs"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_brief_applications_creator" FOREIGN KEY ("creator_organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_brief_applications_creator" ON "brief_applications" ("creator_organization_id")`,
    );

    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."engagements_status_enum" AS ENUM
          ('agreed', 'delivered', 'completed', 'cancelled');
      EXCEPTION WHEN duplicate_object THEN NULL; END $$
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "engagements" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "brief_id" uuid,
        "company_organization_id" uuid NOT NULL,
        "creator_organization_id" uuid NOT NULL,
        "agreed_price" numeric(12,2) NOT NULL,
        "platform_fee" numeric(12,2) NOT NULL DEFAULT 0,
        "commission_rate" numeric(5,2) NOT NULL DEFAULT 0,
        "currency" character varying(3) NOT NULL DEFAULT 'USD',
        "status" "public"."engagements_status_enum" NOT NULL DEFAULT 'agreed',
        "delivered_at" TIMESTAMP WITH TIME ZONE,
        "completed_at" TIMESTAMP WITH TIME ZONE,
        "cancellation_reason" text,
        CONSTRAINT "pk_engagements" PRIMARY KEY ("id"),
        CONSTRAINT "fk_engagements_brief" FOREIGN KEY ("brief_id")
          REFERENCES "briefs"("id") ON DELETE SET NULL,
        CONSTRAINT "fk_engagements_company" FOREIGN KEY ("company_organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_engagements_creator" FOREIGN KEY ("creator_organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_engagements_company" ON "engagements" ("company_organization_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_engagements_creator" ON "engagements" ("creator_organization_id")`,
    );

    // The rate starts at zero: hiring is free while the marketplace has nothing
    // to take a cut of, and the number is raised from Platform Admin when it does.
    await queryRunner.query(`
      INSERT INTO "platform_settings" ("key", "value", "description")
      VALUES (
        'MARKETPLACE_COMMISSION_PERCENT',
        '0',
        'Platform fee on a creator engagement, as a percent of the agreed price, charged on top to the hiring company. 0 means hiring is free.'
      )
      ON CONFLICT ("key") DO NOTHING
    `);

    await queryRunner.query(`
      INSERT INTO "permissions" ("resource", "action", "name", "category", "description", "is_active")
      SELECT v.resource, v.action, v.name, v.category, v.description, true
      FROM (VALUES
        ('creator_profile', 'read', 'Read Creator Profile', 'Marketplace', 'View this workspace''s creator profile'),
        ('creator_profile', 'update', 'Update Creator Profile', 'Marketplace', 'Edit the creator profile and apply to briefs'),
        ('briefs', 'read', 'Read Briefs', 'Marketplace', 'View briefs this organization has posted and who applied'),
        ('briefs', 'write', 'Manage Briefs', 'Marketplace', 'Post briefs and hire the creators who apply'),
        ('engagements', 'read', 'Read Engagements', 'Marketplace', 'View agreed work and its status'),
        ('engagements', 'update', 'Update Engagements', 'Marketplace', 'Mark work delivered, complete or cancelled')
      ) AS v(resource, action, name, category, description)
      WHERE NOT EXISTS (
        SELECT 1 FROM "permissions" p WHERE p."resource" = v.resource AND p."action" = v.action
      )
    `);

    for (const [resource, roles] of Object.entries(CreateMarketplace1775533000000.GRANTS)) {
      for (const [role, actions] of Object.entries(roles)) {
        await queryRunner.query(
          `
          INSERT INTO "role_permissions" ("role", "permission_id", "is_granted")
          SELECT $1::"public"."role_permissions_role_enum", p."id", true
          FROM "permissions" p
          WHERE p."resource" = $3 AND p."action" = ANY($2::text[])
            AND NOT EXISTS (
              SELECT 1 FROM "role_permissions" rp
              WHERE rp."permission_id" = p."id"
                AND rp."role" = $1::"public"."role_permissions_role_enum"
                AND rp."organization_id" IS NULL
                AND rp."role_id" IS NULL
            )
          ON CONFLICT DO NOTHING
          `,
          [role, actions, resource],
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
            AND p."resource" = $3 AND p."action" = ANY($2::text[])
            AND NOT EXISTS (
              SELECT 1 FROM "role_permissions" rp
              WHERE rp."role_id" = r."id" AND rp."permission_id" = p."id"
            )
          ON CONFLICT DO NOTHING
          `,
          [role, actions, resource],
        );
      }
    }

    // Two pages, each shown to the side that needs it: a creator finds work,
    // a company hires. Engagements is the one both sides share.
    await queryRunner.query(`
      INSERT INTO "sidebar_items"
        ("label", "path", "icon_name", "sort_order", "allowed_account_types", "required_permission", "description")
      SELECT v.label, v.path, v.icon, v.sort_order, v.account_types::jsonb, v.permission, v.description
      FROM (VALUES
        ('Find work', '/find-work', 'Search', 16, '["creator"]', 'creator_profile:read', 'Briefs from companies looking for a creator'),
        ('Hire creators', '/briefs', 'Campaign', 17, '["company", "agency"]', 'briefs:read', 'Post a brief and hire a creator'),
        ('Engagements', '/engagements', 'Handshake', 18, '["company", "agency", "creator"]', 'engagements:read', 'Work agreed between a company and a creator')
      ) AS v(label, path, icon, sort_order, account_types, permission, description)
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" s WHERE s."path" = v.path)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "sidebar_items" WHERE "path" IN ('/find-work', '/briefs', '/engagements')`,
    );
    await queryRunner.query(`
      DELETE FROM "role_permissions"
      WHERE "permission_id" IN (
        SELECT "id" FROM "permissions"
        WHERE "resource" IN ('creator_profile', 'briefs', 'engagements')
      )
    `);
    await queryRunner.query(
      `DELETE FROM "permissions" WHERE "resource" IN ('creator_profile', 'briefs', 'engagements')`,
    );
    await queryRunner.query(
      `DELETE FROM "platform_settings" WHERE "key" = 'MARKETPLACE_COMMISSION_PERCENT'`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "engagements"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "brief_applications"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "briefs"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "creator_profiles"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."engagements_status_enum"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."brief_applications_status_enum"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."briefs_status_enum"`);
  }
}
