import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Referrals: an organization invites another, and earns a share of what that
 * organization pays.
 *
 * The code lives on the organization rather than in its own table — one code per
 * organization, and nothing else to keep in step. The referral row records the
 * pairing, so a code that is later rotated does not orphan the reward history.
 */
export class CreateReferrals1775526000000 implements MigrationInterface {
  name = 'CreateReferrals1775526000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "organizations"
      ADD COLUMN IF NOT EXISTS "referral_code" character varying(32)
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "idx_organizations_referral_code"
      ON "organizations" ("referral_code")
      WHERE "referral_code" IS NOT NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "referrals" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "referrer_organization_id" uuid NOT NULL,
        "referred_organization_id" uuid NOT NULL,
        "code" character varying(32) NOT NULL,
        "status" character varying(20) NOT NULL DEFAULT 'signed_up',
        "reward_total" numeric(10,2) NOT NULL DEFAULT 0,
        "first_rewarded_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "pk_referrals" PRIMARY KEY ("id"),
        CONSTRAINT "fk_referrals_referrer" FOREIGN KEY ("referrer_organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "fk_referrals_referred" FOREIGN KEY ("referred_organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_referrals_referrer"
      ON "referrals" ("referrer_organization_id")
    `);
    // One referral per organization: whoever brought them in is settled once.
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "idx_referrals_referred"
      ON "referrals" ("referred_organization_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "referrals"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_organizations_referral_code"`);
    await queryRunner.query(`ALTER TABLE "organizations" DROP COLUMN IF EXISTS "referral_code"`);
  }
}
