import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Let an invitation be accepted or declined instead of taking effect immediately.
 *
 * Until now inviting somebody added them to the organization there and then: they were a
 * member before they knew about it, and had no way to say no. For an existing account
 * that is worse than impolite — anyone who knows your email could attach you to their
 * organization, and you would find yourself in their switcher.
 *
 * A pending membership grants nothing. `is_active` stays false until the invitation is
 * accepted, which is what the existing access checks already filter on, so no
 * authorization path has to learn about the new column to be safe.
 *
 * Existing memberships are marked accepted: they were created under the old rule, where
 * being added *was* the acceptance, and demoting them to pending would lock people out of
 * organizations they are already working in.
 */
export class AddMembershipInvitationStatus1775510000000 implements MigrationInterface {
  name = 'AddMembershipInvitationStatus1775510000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "organization_members"
        ADD COLUMN "status" character varying(20) NOT NULL DEFAULT 'accepted',
        ADD COLUMN "invited_by_user_id" uuid,
        ADD COLUMN "invitation_token" character varying(64),
        ADD COLUMN "invited_at" TIMESTAMP WITH TIME ZONE,
        ADD COLUMN "responded_at" TIMESTAMP WITH TIME ZONE
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "organization_members"."status" IS
        'pending until the invitee answers, then accepted or rejected. A pending row is never active.'
    `);

    await queryRunner.query(`
      ALTER TABLE "organization_members"
        ADD CONSTRAINT "FK_organization_members_invited_by"
        FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL
    `);

    // The token is how an emailed link identifies the invitation without a session, so it
    // has to be unique — and only where one exists, since accepted rows carry none.
    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_organization_members_token"
        ON "organization_members" ("invitation_token")
        WHERE "invitation_token" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_organization_members_status"
        ON "organization_members" ("status")
    `);

    // Everything that already exists predates the choice, so it counts as accepted.
    await queryRunner.query(`
      UPDATE "organization_members"
      SET "status" = 'accepted'
      WHERE "status" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_organization_members_token"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_organization_members_status"`);
    await queryRunner.query(`
      ALTER TABLE "organization_members"
        DROP CONSTRAINT IF EXISTS "FK_organization_members_invited_by"
    `);
    await queryRunner.query(`
      ALTER TABLE "organization_members"
        DROP COLUMN "status",
        DROP COLUMN "invited_by_user_id",
        DROP COLUMN "invitation_token",
        DROP COLUMN "invited_at",
        DROP COLUMN "responded_at"
    `);
  }
}
