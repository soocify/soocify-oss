import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Saved hashtag sets become a paid feature.
 *
 * Both free tiers — the company "Free" plan and "Creator Free" — go to zero
 * rather than two. Existing sets are left in place: a downgrade should not
 * delete somebody's work, and the limit check treats them as over the allowance
 * so they are shown but not usable.
 */
export class FreePlanNoHashtagSets1775536000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "subscription_plans"
            SET "limits" = jsonb_set("limits", '{maxHashtagSets}', '0'::jsonb, true)
            WHERE "slug" IN ('company-free', 'creator-free')
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "subscription_plans"
            SET "limits" = jsonb_set("limits", '{maxHashtagSets}', '2'::jsonb, true)
            WHERE "slug" IN ('company-free', 'creator-free')
        `);
    }

}
