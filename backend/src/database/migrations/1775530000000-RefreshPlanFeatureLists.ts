import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Rebuild the bullet list each plan card shows, from the plan's own numbers.
 *
 * The repricing migrations changed `limits`, `capabilities` and prices, but not
 * `features` — and `features` is what the card renders. So Agency Starter was
 * advertising "25 social accounts, 100 posts per month" while the plan actually
 * granted 20 and 1,500. Someone could have bought it on the strength of a number
 * we no longer honoured.
 *
 * Derived rather than written by hand, so the two cannot drift apart again: the
 * next price change regenerates these from the same source.
 *
 * The wording says "in total" wherever a number could be mistaken for a
 * per-client or per-channel allowance, because on an agency plan that is exactly
 * the question people ask.
 */
export class RefreshPlanFeatureLists1775530000000 implements MigrationInterface {
  name = 'RefreshPlanFeatureLists1775530000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const plans: {
      id: string;
      account_type: string;
      max_social_accounts: number;
      max_users: number;
      max_clients: number;
      limits: Record<string, number> | null;
      capabilities: Record<string, boolean> | null;
    }[] = await queryRunner.query(`
      SELECT "id", "account_type", "max_social_accounts", "max_users", "max_clients",
             "limits", "capabilities"
      FROM "subscription_plans"
    `);

    for (const plan of plans) {
      const limits = plan.limits || {};
      const caps = plan.capabilities || {};
      const isAgency = plan.account_type === 'agency';
      const count = (value: number) => value.toLocaleString('en-US');

      const features: string[] = [];

      if (isAgency) {
        features.push(
          plan.max_clients === -1 ? 'Unlimited clients' : `${plan.max_clients} clients`,
        );
      }

      features.push(
        plan.max_social_accounts === -1
          ? 'Unlimited channels'
          : `${plan.max_social_accounts} channels${isAgency ? ' in total, shared across clients' : ''}`,
      );

      features.push(
        plan.max_users === -1
          ? 'Unlimited team members'
          : `${plan.max_users} team member${plan.max_users === 1 ? '' : 's'}`,
      );

      const posts = limits.maxPostsPerMonth ?? -1;
      features.push(
        posts === -1
          ? 'Unlimited posts'
          : `${count(posts)} posts a month${isAgency ? ' across every client' : ''}`,
      );

      if (limits.maxCategories !== undefined) {
        features.push(
          limits.maxCategories === -1
            ? 'Unlimited category queues'
            : `${limits.maxCategories} category queues`,
        );
      }

      if (limits.maxFeeds !== undefined) {
        features.push(
          limits.maxFeeds === -1 ? 'Unlimited RSS feeds' : `${limits.maxFeeds} RSS feeds`,
        );
      }

      if (limits.analyticsDays !== undefined) {
        features.push(
          limits.analyticsDays === -1
            ? 'Analytics kept for good'
            : `${limits.analyticsDays} days of analytics`,
        );
      }

      features.push(
        caps.hasPremiumChannels ? 'X (Twitter) included' : 'X (Twitter) on paid plans',
      );

      const extras: [keyof typeof caps, string][] = [
        ['hasInbox', 'Comments, messages and reviews in one inbox'],
        ['hasContentQueue', 'Category queues with evergreen recycling'],
        ['hasApprovalWorkflows', 'Approval workflows'],
        ['hasAdvancedAnalytics', 'Advanced analytics'],
        ['hasApiAccess', 'API and webhooks'],
        ['hasWhiteLabel', 'Your branding, not ours'],
        ['hasPrioritySupport', 'Priority support'],
      ];

      for (const [flag, label] of extras) {
        if (caps[flag]) features.push(label);
      }

      await queryRunner.query(`UPDATE "subscription_plans" SET "features" = $2::jsonb WHERE "id" = $1`, [
        plan.id,
        JSON.stringify(features),
      ]);
    }
  }

  public async down(): Promise<void> {
    // The previous lists described limits the plans no longer grant; restoring
    // them would put the wrong numbers back in front of customers.
  }
}
