import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Let one account belong to several organizations.
 *
 * Until now an account was pinned to one organization by `users.organization_id`,
 * so the same email could never be a creator for two agencies. Membership moves to
 * its own table, with the role attached to the membership rather than the person.
 *
 * `users.organization_id` stays as the account's home organization — where it was
 * created and where login lands — so nothing that reads it has to change. Every
 * existing user is backfilled with exactly the membership they already had.
 */
export class CreateOrganizationMembers1775503000000 implements MigrationInterface {
  name = 'CreateOrganizationMembers1775503000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "organization_members" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "user_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "role" "public"."users_role_enum" NOT NULL DEFAULT 'viewer',
        "role_id" uuid,
        "is_active" boolean NOT NULL DEFAULT true,
        "joined_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_organization_members" PRIMARY KEY ("id"),
        CONSTRAINT "uq_organization_members_user_org" UNIQUE ("user_id", "organization_id"),
        CONSTRAINT "fk_organization_members_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_organization_members_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_organization_members_user"
      ON "organization_members" ("user_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_organization_members_organization"
      ON "organization_members" ("organization_id")
    `);

    // Every existing user keeps exactly the access they had, as a membership.
    await queryRunner.query(`
      INSERT INTO "organization_members"
        ("user_id", "organization_id", "role", "role_id", "is_active", "joined_at")
      SELECT u."id", u."organization_id", u."role", u."role_id", u."is_active", u."created_at"
      FROM "users" u
      WHERE NOT EXISTS (
        SELECT 1 FROM "organization_members" m
        WHERE m."user_id" = u."id" AND m."organization_id" = u."organization_id"
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "organization_members"`);
  }
}
