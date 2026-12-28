import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The free plans advertise "1 RSS feed" and allow one (`maxFeeds: 1`), but carry
 * `hasRssImport: false`.
 *
 * That disagreement sat harmless while nothing read the capability. Adding a
 * guard to feed creation turned it into a live contradiction: a customer who was
 * promised one feed, and whose limit allows one, would be refused outright.
 *
 * The advertised promise wins — the customer was told they get it — so the
 * capability is turned on and `maxFeeds` does the limiting, which is what a
 * count is for.
 */
export class FreePlanRssConsistency1775539000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "subscription_plans"
            SET "capabilities" = jsonb_set("capabilities", '{hasRssImport}', 'true'::jsonb, true)
            WHERE "slug" IN ('company-free', 'creator-free')
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "subscription_plans"
            SET "capabilities" = jsonb_set("capabilities", '{hasRssImport}', 'false'::jsonb, true)
            WHERE "slug" IN ('company-free', 'creator-free')
        `);
    }

}
