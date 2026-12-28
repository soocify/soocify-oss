import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Platform review state for organizations. Account types flagged
 * `requires_approval` (creator, out of the box) land here as pending and
 * cannot publish anywhere until an admin approves them.
 *
 * Existing organizations are backfilled as approved — this gate is only meant
 * to hold new creator signups.
 */
export class AddCreatorAccountsAndApproval1775501000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'organizations_approval_status_enum') THEN
          CREATE TYPE "public"."organizations_approval_status_enum" AS ENUM('pending', 'approved', 'rejected');
        END IF;
      END$$;
    `);

    await queryRunner.query(`
      ALTER TABLE "organizations"
      ADD COLUMN IF NOT EXISTS "approval_status" "public"."organizations_approval_status_enum" NOT NULL DEFAULT 'approved',
      ADD COLUMN IF NOT EXISTS "approved_at" TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS "approved_by_id" uuid,
      ADD COLUMN IF NOT EXISTS "rejection_reason" text,
      ADD COLUMN IF NOT EXISTS "privacy_policy_accepted_at" TIMESTAMP WITH TIME ZONE,
      ADD COLUMN IF NOT EXISTS "privacy_policy_version" character varying(255)
    `);

    // Everything that already exists predates the gate, so it stays publishable.
    await queryRunner.query(`
      UPDATE "organizations"
      SET "approval_status" = 'approved', "approved_at" = COALESCE("approved_at", now())
      WHERE "approval_status" IS DISTINCT FROM 'approved'
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_organizations_approval_status"
      ON "organizations" ("approval_status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."idx_organizations_approval_status"`);
    await queryRunner.query(`
      ALTER TABLE "organizations"
      DROP COLUMN IF EXISTS "approval_status",
      DROP COLUMN IF EXISTS "approved_at",
      DROP COLUMN IF EXISTS "approved_by_id",
      DROP COLUMN IF EXISTS "rejection_reason",
      DROP COLUMN IF EXISTS "privacy_policy_accepted_at",
      DROP COLUMN IF EXISTS "privacy_policy_version"
    `);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."organizations_approval_status_enum"`);
  }
}
