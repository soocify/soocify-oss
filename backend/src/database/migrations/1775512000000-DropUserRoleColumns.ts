import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Move a person's role out of the user row and onto their membership.
 *
 * `users.role` was a single value for an account that can belong to several
 * organizations, with a different role in each. It could only ever be correct for one of
 * them, and it read as authoritative when it was not: every request already replaced it
 * with the role from `organization_members` for whichever organization was being used.
 * Two of today's bugs came from trusting the user row instead of the membership.
 *
 * The properties survive in memory — 73 `@Roles()` guards read `user.role` — but they are
 * filled in from the membership rather than selected from this table.
 *
 * Anything still holding a role here is copied onto its membership first, so no access is
 * lost by dropping the columns.
 */
export class DropUserRoleColumns1775512000000 implements MigrationInterface {
  name = 'DropUserRoleColumns1775512000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Give anyone without a membership one for their home organization, or dropping the
    // column would leave them with no role anywhere.
    await queryRunner.query(`
      INSERT INTO "organization_members"
        ("user_id", "organization_id", "role", "role_id", "is_active", "joined_at", "status")
      SELECT u."id", u."organization_id", u."role", u."role_id", true, now(), 'accepted'
      FROM "users" u
      WHERE u."organization_id" IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM "organization_members" m
          WHERE m."user_id" = u."id" AND m."organization_id" = u."organization_id"
        )
    `);

    // Where a membership exists but never received a role row, take the user's.
    await queryRunner.query(`
      UPDATE "organization_members" m
      SET "role_id" = u."role_id"
      FROM "users" u
      WHERE m."user_id" = u."id"
        AND m."role_id" IS NULL
        AND u."role_id" IS NOT NULL
    `);

    // The index goes with the column it covers.
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_users_role"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_users_role_id"`);

    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "role_id"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "role"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
        ADD COLUMN "role" "users_role_enum" NOT NULL DEFAULT 'viewer',
        ADD COLUMN "role_id" uuid
    `);

    // Restore from the membership in the account's home organization.
    await queryRunner.query(`
      UPDATE "users" u
      SET "role" = m."role", "role_id" = m."role_id"
      FROM "organization_members" m
      WHERE m."user_id" = u."id" AND m."organization_id" = u."organization_id"
    `);

    await queryRunner.query(`CREATE INDEX "idx_users_role" ON "users" ("role")`);
  }
}
