import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Hashtags become a paid feature on the free tiers.
 *
 * Separate from `maxHashtagSets`, which only governs *saved* sets. This is the
 * feature itself: typing hashtags onto a post is what the free plans lose, so it
 * is a capability rather than a count.
 *
 * Only the free plans are written. Every other plan leaves the flag absent,
 * which the capability check reads as included — an older plan row should not
 * lose a feature it was sold with because a flag was added later.
 */
export class FreePlanNoHashtags1775538000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "subscription_plans"
            SET "capabilities" = jsonb_set("capabilities", '{hasHashtags}', 'false'::jsonb, true)
            WHERE "slug" IN ('company-free', 'creator-free')
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "subscription_plans"
            SET "capabilities" = "capabilities" - 'hasHashtags'
            WHERE "slug" IN ('company-free', 'creator-free')
        `);
    }

}
