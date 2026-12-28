import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lower subscription pricing across all paid tiers so Soocify undercuts major
 * competitors (Buffer, Hootsuite, SocialBee, Sprout Social) on per-channel and
 * agency cost, while refreshing the feature bullets to surface AI credits,
 * media storage, hashtag sets, and agency client tools.
 */
export class LowerPricingAndRefreshFeatures1775720000000 implements MigrationInterface {
  name = 'LowerPricingAndRefreshFeatures1775720000000';

  private static readonly UPDATES: Array<{
    slug: string;
    monthly: number;
    yearly: number;
    users: number;
    accounts: number;
    clients: number;
    aiCredits: number;
    storageGb: number;
    analyticsDays: number;
    maxDailySyncs: number;
    features: string[];
  }> = [
    {
      slug: 'creator-free',
      monthly: 0,
      yearly: 0,
      users: 1,
      accounts: 3,
      clients: 0,
      aiCredits: 15,
      storageGb: 1,
      analyticsDays: 14,
      maxDailySyncs: 1,
      features: [
        '3 social channels',
        'Just you',
        '10 queued posts per channel',
        '15 AI Studio credits / month',
        '1 GB media storage',
        '14 days of analytics',
        '1 channel sync / day',
      ],
    },
    {
      slug: 'creator-pro',
      monthly: 4,
      yearly: 39,
      users: 1,
      accounts: 6,
      clients: 0,
      aiCredits: 150,
      storageGb: 15,
      analyticsDays: 180,
      maxDailySyncs: 4,
      features: [
        '6 social channels ($0.67/channel)',
        'Just you',
        'Unlimited posts & scheduling',
        '150 AI Studio credits / month',
        '15 GB media storage',
        '10 category queues & 10 RSS feeds',
        'Hashtag sets & search',
        '180 days of analytics · 4 syncs / day',
        'Unified inbox & X (Twitter) included',
      ],
    },
    {
      slug: 'company-free',
      monthly: 0,
      yearly: 0,
      users: 1,
      accounts: 3,
      clients: 0,
      aiCredits: 15,
      storageGb: 1,
      analyticsDays: 14,
      maxDailySyncs: 1,
      features: [
        '3 social channels',
        '1 team member',
        '10 queued posts per channel',
        '15 AI Studio credits / month',
        '1 GB media storage',
        '14 days of analytics',
        '1 channel sync / day',
      ],
    },
    {
      slug: 'company-starter',
      monthly: 9,
      yearly: 90,
      users: 3,
      accounts: 8,
      clients: 0,
      aiCredits: 300,
      storageGb: 30,
      analyticsDays: 365,
      maxDailySyncs: 4,
      features: [
        '8 social channels',
        '3 team members',
        'Unlimited posts & scheduling',
        '300 AI Studio credits / month',
        '30 GB media storage',
        '10 category queues & 10 RSS feeds',
        'Hashtag sets & search',
        '1 year of analytics · 4 syncs / day',
        'Unified inbox & X (Twitter) included',
      ],
    },
    {
      slug: 'company-professional',
      monthly: 24,
      yearly: 240,
      users: 10,
      accounts: 20,
      clients: 0,
      aiCredits: 1000,
      storageGb: 100,
      analyticsDays: -1,
      maxDailySyncs: 12,
      features: [
        '20 social channels',
        '10 team members',
        'Unlimited posts & scheduling',
        '1,000 AI Studio credits / month',
        '100 GB media storage',
        '50 category queues & 30 RSS feeds',
        'Analytics kept for good · 12 syncs / day',
        'Approval workflows & Unified inbox',
        'API, webhooks & Priority support',
      ],
    },
    {
      slug: 'company-enterprise',
      monthly: 49,
      yearly: 490,
      users: -1,
      accounts: 50,
      clients: 0,
      aiCredits: 3000,
      storageGb: 500,
      analyticsDays: -1,
      maxDailySyncs: -1,
      features: [
        '50 social channels',
        'Unlimited team members',
        'Unlimited posts & scheduling',
        '3,000 AI Studio credits / month',
        '500 GB media storage',
        'Unlimited category queues & RSS feeds',
        'Analytics kept for good · Unlimited syncs',
        'White-label branding & Approval workflows',
        'API, webhooks & Priority support',
      ],
    },
    {
      slug: 'agency-starter',
      monthly: 29,
      yearly: 290,
      users: 5,
      accounts: 25,
      clients: 6,
      aiCredits: 600,
      storageGb: 100,
      analyticsDays: 365,
      maxDailySyncs: 6,
      features: [
        '6 client workspaces',
        '25 social channels shared across clients',
        '5 team members with client access roles',
        'Unlimited posts across every client',
        '600 AI Studio credits / month',
        '100 GB media storage',
        'Per-client hashtag sets & approvals',
        'Client billing & invoices',
        '1 year of analytics · 6 syncs / day',
      ],
    },
    {
      slug: 'agency-professional',
      monthly: 69,
      yearly: 690,
      users: 15,
      accounts: 75,
      clients: 25,
      aiCredits: 2500,
      storageGb: 300,
      analyticsDays: -1,
      maxDailySyncs: 24,
      features: [
        '25 client workspaces',
        '75 social channels shared across clients',
        '15 team members with client access roles',
        'Unlimited posts across every client',
        '2,500 AI Studio credits / month',
        '300 GB media storage',
        'White-label branding & Approval workflows',
        'Client billing & invoices',
        'Analytics kept for good · 24 syncs / day',
      ],
    },
    {
      slug: 'agency-enterprise',
      monthly: 149,
      yearly: 1490,
      users: -1,
      accounts: -1,
      clients: -1,
      aiCredits: 10000,
      storageGb: 1000,
      analyticsDays: -1,
      maxDailySyncs: -1,
      features: [
        'Unlimited client workspaces',
        'Unlimited social channels',
        'Unlimited team members',
        'Unlimited posts across every client',
        '10,000 AI Studio credits / month',
        '1 TB (1,000 GB) media storage',
        'White-label branding & Approval workflows',
        'Client billing, API, Unlimited syncs & Priority support',
      ],
    },
  ];

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const plan of LowerPricingAndRefreshFeatures1775720000000.UPDATES) {
      await queryRunner.query(
        `
        UPDATE "subscription_plans"
        SET
          "price_monthly" = $2,
          "price_yearly" = $3,
          "max_users" = $4,
          "max_social_accounts" = $5,
          "max_clients" = $6,
          "limits" = COALESCE("limits", '{}'::jsonb) || jsonb_build_object(
            'maxUsers', $4::int,
            'maxSocialAccounts', $5::int,
            'maxClients', $6::int,
            'aiCreditsPerMonth', $7::int,
            'storageGb', $8::int,
            'analyticsDays', $9::int,
            'maxDailySyncs', $10::int
          ),
          "features" = $11::jsonb
        WHERE "slug" = $1
        `,
        [
          plan.slug,
          plan.monthly,
          plan.yearly,
          plan.users,
          plan.accounts,
          plan.clients,
          plan.aiCredits,
          plan.storageGb,
          plan.analyticsDays,
          plan.maxDailySyncs,
          JSON.stringify(plan.features),
        ],
      );
    }
  }

  public async down(): Promise<void> {
    // Pricing updates are forward-only; previous values are in 1775524000000-RepriceSubscriptionPlans.
  }
}
