import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Give invitations a lifetime.
 *
 * The token in an invitation link is a bearer credential: whoever holds it can accept,
 * and for an address with no account yet, accepting creates that account. Until now
 * nothing ever ended that — a link forwarded, logged by a mail gateway, or sitting in
 * an old inbox stayed usable indefinitely.
 *
 * Fourteen days is long enough to survive a holiday and short enough that a leaked link
 * stops working. It is only a default: `invitation_expires_at` is a column, so an
 * invitation can be extended by re-sending it.
 *
 * Existing invitations are dated from when they were sent rather than from now, so this
 * does not silently hand a fresh two weeks to links that have been out for months.
 */
export class ExpireInvitations1775517000000 implements MigrationInterface {
  name = 'ExpireInvitations1775517000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "organization_members"
        ADD COLUMN "invitation_expires_at" TIMESTAMP WITH TIME ZONE
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "organization_members"."invitation_expires_at" IS
        'When the invitation token stops working. Null means it never expires, which is only true of rows predating this.'
    `);

    await queryRunner.query(`
      UPDATE "organization_members"
      SET "invitation_expires_at" = COALESCE("invited_at", "created_at") + interval '14 days'
      WHERE "status" = 'pending' AND "invitation_token" IS NOT NULL
    `);

    // Answering an invitation reads it by token; the expiry is checked in the same
    // breath, so it belongs on the same index.
    await queryRunner.query(`
      CREATE INDEX "idx_organization_members_invitation_expiry"
        ON "organization_members" ("invitation_expires_at")
        WHERE "invitation_token" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_organization_members_invitation_expiry"`);
    await queryRunner.query(
      `ALTER TABLE "organization_members" DROP COLUMN "invitation_expires_at"`,
    );
  }
}
