import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Say the numbers in English.
 *
 * The generated lists read "1 RSS feeds" and, on the creator plans, "1 team
 * member" — a solo creator has no team, and the phrase made a plan built for them
 * sound like a business tier with most of it removed.
 *
 * Everything countable is pluralised through one helper here, so the next plan
 * that lands on a count of one reads properly without anyone noticing it.
 */
export class PolishPlanFeatureWording1775531000000 implements MigrationInterface {
  name = 'PolishPlanFeatureWording1775531000000';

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

    /** "1 channel", "20 channels", "1,500 posts" — never "1 channels". */
    const many = (count: number, singular: string, plural = `${singular}s`) =>
      `${count.toLocaleString('en-US')} ${count === 1 ? singular : plural}`;

    for (const plan of plans) {
      const limits = plan.limits || {};
      const caps = plan.capabilities || {};
      const isAgency = plan.account_type === 'agency';
      const isSolo = plan.account_type === 'creator';

      const features: string[] = [];

      if (isAgency) {
        features.push(
          plan.max_clients === -1 ? 'Unlimited clients' : many(plan.max_clients, 'client'),
        );
      }

      features.push(
        plan.max_social_accounts === -1
          ? 'Unlimited channels'
          : many(plan.max_social_accounts, 'channel') +
              (isAgency ? ' in total, shared across clients' : ''),
      );

      // A creator plan is for one person by design; "1 team member" reads as a
      // restriction rather than the point of the plan.
      if (isSolo) {
        features.push('Just you');
      } else {
        features.push(
          plan.max_users === -1 ? 'Unlimited team members' : many(plan.max_users, 'team member'),
        );
      }

      const posts = limits.maxPostsPerMonth ?? -1;
      features.push(
        posts === -1
          ? 'Unlimited posts'
          : `${many(posts, 'post')} a month${isAgency ? ' across every client' : ''}`,
      );

      if (limits.maxCategories !== undefined) {
        features.push(
          limits.maxCategories === -1
            ? 'Unlimited category queues'
            : many(limits.maxCategories, 'category queue'),
        );
      }

      if (limits.maxFeeds !== undefined) {
        features.push(
          limits.maxFeeds === -1 ? 'Unlimited RSS feeds' : many(limits.maxFeeds, 'RSS feed'),
        );
      }

      if (limits.analyticsDays !== undefined) {
        features.push(
          limits.analyticsDays === -1
            ? 'Analytics kept for good'
            : limits.analyticsDays >= 365
              ? many(Math.round(limits.analyticsDays / 365), 'year') + ' of analytics'
              : many(limits.analyticsDays, 'day') + ' of analytics',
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

      await queryRunner.query(
        `UPDATE "subscription_plans" SET "features" = $2::jsonb WHERE "id" = $1`,
        [plan.id, JSON.stringify(features)],
      );
    }
  }

  public async down(): Promise<void> {
    // Only wording changed; the previous text described the same limits, badly.
  }
}
