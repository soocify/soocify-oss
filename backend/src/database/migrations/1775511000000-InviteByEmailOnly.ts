import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Let an invitation exist before the person does.
 *
 * Inviting used to require creating the account first, which is why the inviter had to
 * type someone else's first and last name and why the invitee received a password chosen
 * for them. Both are the wrong way round: the inviter knows an email address, and the
 * person's own name and password are theirs to set.
 *
 * So a membership may now name an email with no user behind it. It is filled in when the
 * invitation is accepted, at which point the account is created with the details the
 * invitee gave.
 *
 * The old uniqueness rule cannot cover this: SQL treats every NULL as distinct, so with a
 * null user_id the same address could be invited twice. A second partial index keys the
 * pending ones by address instead.
 */
export class InviteByEmailOnly1775511000000 implements MigrationInterface {
  name = 'InviteByEmailOnly1775511000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "organization_members"
        ALTER COLUMN "user_id" DROP NOT NULL,
        ADD COLUMN "invited_email" character varying(255)
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "organization_members"."invited_email" IS
        'Who was invited, when no account exists yet. Cleared once the invitation is accepted and user_id is set.'
    `);

    // One outstanding invitation per address per organization. Case-insensitive, because
    // an address is not case sensitive and two spellings are the same person.
    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_organization_members_invited_email"
        ON "organization_members" ("organization_id", lower("invited_email"))
        WHERE "invited_email" IS NOT NULL AND "user_id" IS NULL
    `);

    // A row must identify somebody, one way or the other.
    await queryRunner.query(`
      ALTER TABLE "organization_members"
        ADD CONSTRAINT "chk_organization_members_identity"
        CHECK ("user_id" IS NOT NULL OR "invited_email" IS NOT NULL)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "organization_members"
        DROP CONSTRAINT IF EXISTS "chk_organization_members_identity"
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_organization_members_invited_email"`);
    await queryRunner.query(`
      DELETE FROM "organization_members" WHERE "user_id" IS NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "organization_members"
        DROP COLUMN "invited_email",
        ALTER COLUMN "user_id" SET NOT NULL
    `);
  }
}
