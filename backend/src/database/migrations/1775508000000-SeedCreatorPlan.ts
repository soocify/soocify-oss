import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The free plan every creator signs up on.
 *
 * Inserted here rather than through the plans seed, which truncates the table:
 * running that on an environment where an admin has edited pricing would throw
 * their work away to add one row.
 */
export class SeedCreatorPlan1775508000000 implements MigrationInterface {
  name = 'SeedCreatorPlan1775508000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "subscription_plans"
        ("name", "slug", "description", "tier", "account_type", "price_monthly", "price_yearly",
         "is_popular", "is_custom_price", "max_users", "max_posts_per_month", "max_social_accounts",
         "max_clients", "features", "limits", "capabilities", "display_order", "trial_days", "is_active")
      SELECT
        'Creator Free', 'creator-free',
        'For individual creators publishing from their own accounts. Free, once the account is approved.',
        'free', 'creator', 0, 0,
        false, false, 1, 30, 3,
        0,
        '["3 social accounts", "30 posts per month", "1 user", "Post scheduling", "Basic analytics", "Collaboration requests from brands"]'::jsonb,
        '{"maxSocialAccounts": 3, "maxPostsPerMonth": 30, "maxUsers": 1, "maxClients": 0}'::jsonb,
        '{"hasAdvancedAnalytics": false, "hasApiAccess": false, "hasWhiteLabel": false, "hasPrioritySupport": false, "hasApprovalWorkflows": false}'::jsonb,
        1,
        -- No trial: the plan is already free, and a countdown on it would only
        -- promise an expiry that never comes.
        0,
        true
      WHERE NOT EXISTS (
        SELECT 1 FROM "subscription_plans" WHERE "slug" = 'creator-free'
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM "subscription_plans" WHERE "slug" = 'creator-free'
    `);
  }
}
