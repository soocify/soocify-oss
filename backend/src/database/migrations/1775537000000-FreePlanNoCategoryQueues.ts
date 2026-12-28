import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Category queues become a paid feature on the free tiers.
 *
 * The bullet list is updated in the same migration as the number it describes.
 * Left alone, the pricing page would keep promising "2 category queues" on a
 * plan that allows none — and the limit check would then refuse something the
 * customer was told they had.
 */
export class FreePlanNoCategoryQueues1775537000000 implements MigrationInterface {

    private static readonly FREE_SLUGS = ['company-free', 'creator-free'];

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "subscription_plans"
            SET "limits" = jsonb_set("limits", '{maxCategories}', '0'::jsonb, true)
            WHERE "slug" IN ('company-free', 'creator-free')
        `);

        // "2 category queues" is no longer true, and a promise nobody can keep is
        // worse than a shorter list.
        await queryRunner.query(`
            UPDATE "subscription_plans"
            SET "features" = (
                SELECT COALESCE(jsonb_agg(feature), '[]'::jsonb)
                FROM jsonb_array_elements("features") AS feature
                WHERE feature::text NOT ILIKE '%category queue%'
            )
            WHERE "slug" IN ('company-free', 'creator-free')
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "subscription_plans"
            SET "limits" = jsonb_set("limits", '{maxCategories}', '2'::jsonb, true)
            WHERE "slug" IN ('company-free', 'creator-free')
        `);
        await queryRunner.query(`
            UPDATE "subscription_plans"
            SET "features" = "features" || '["2 category queues"]'::jsonb
            WHERE "slug" IN ('company-free', 'creator-free')
        `);
    }

}
