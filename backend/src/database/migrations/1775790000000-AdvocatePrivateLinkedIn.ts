import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Keep an advocate's own LinkedIn link inside the advocacy tables.
 *
 * It used to be a channel of the workspace: visible to every admin, offered in the post
 * composer, synced for analytics and counted against the plan's channel limit. A
 * person's own profile is none of the company's business beyond the reshares they
 * choose to make, and LinkedIn's terms say as much — member data is for that member.
 *
 * So an advocate now holds just what resharing needs: their member URN and an
 * encrypted access token. No name, photo or other profile data is kept.
 */
export class AdvocatePrivateLinkedIn1775790000000 implements MigrationInterface {
  name = 'AdvocatePrivateLinkedIn1775790000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "advocacy_advocates" ALTER COLUMN "social_account_id" DROP NOT NULL`);
    await queryRunner.query(`
      ALTER TABLE "advocacy_advocates"
        ADD COLUMN IF NOT EXISTS "linkedin_member_urn" varchar(120) NULL,
        ADD COLUMN IF NOT EXISTS "access_token" text NULL,
        ADD COLUMN IF NOT EXISTS "token_expires_at" timestamptz NULL
    `);
    // One person per LinkedIn profile in a workspace.
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_advocacy_advocates_member"
        ON "advocacy_advocates" ("organization_id", "linkedin_member_urn")
        WHERE "linkedin_member_urn" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_advocacy_advocates_member"`);
    // Rows linked the private way have no channel to fall back to.
    await queryRunner.query(`DELETE FROM "advocacy_advocates" WHERE "social_account_id" IS NULL`);
    await queryRunner.query(`
      ALTER TABLE "advocacy_advocates"
        DROP COLUMN IF EXISTS "token_expires_at",
        DROP COLUMN IF EXISTS "access_token",
        DROP COLUMN IF EXISTS "linkedin_member_urn"
    `);
    await queryRunner.query(`ALTER TABLE "advocacy_advocates" ALTER COLUMN "social_account_id" SET NOT NULL`);
  }
}
