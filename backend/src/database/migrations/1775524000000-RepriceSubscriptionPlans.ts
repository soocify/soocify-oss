import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Reprice around what actually costs money to serve.
 *
 * The old plans capped *publishing* — 50 posts a month on a five-channel plan,
 * 100 on a twenty-five-channel agency plan. Posting daily to five channels is 150
 * posts, so the plan ran out on day ten, and every competitor advertises
 * unlimited publishing. Capping the thing customers came for, which costs us
 * almost nothing, while leaving the expensive things uncapped, was backwards.
 *
 * What it actually costs to serve a customer: a fixed server bill, media storage,
 * AI generations, and X. Everything except X is either fixed or pennies, so those
 * are the caps that remain — and X, whose API is billed to us app-wide and jumps
 * from $200 to $5,000 a month at 3,000 posts, is kept off the free plans
 * entirely.
 *
 * Prices come down accordingly: cheapest per channel in the market, and still
 * profitable at a handful of customers.
 */
export class RepriceSubscriptionPlans1775524000000 implements MigrationInterface {
  name = 'RepriceSubscriptionPlans1775524000000';

  /**
   * `maxPostsPerMonth: -1` means unlimited. `maxQueuedPosts` bounds only the free
   * plans — a free account can schedule ten posts *at a time*, which is a soft
   * ceiling on storage rather than a punishment for using the product.
   */
  private static readonly PLANS = [
    // ---- Creator -----------------------------------------------------------
    {
      slug: 'creator-free',
      name: 'Creator Free',
      accountType: 'creator',
      tier: 'free',
      description: 'Everything you need to keep posting, for one person.',
      monthly: 0,
      yearly: 0,
      users: 1,
      accounts: 2,
      clients: 0,
      order: 10,
      popular: false,
      trialDays: 0,
      limits: { maxQueuedPosts: 10, aiCreditsPerMonth: 10, storageGb: 1, analyticsDays: 7 },
      capabilities: {
        hasApiAccess: false,
        hasWhiteLabel: false,
        hasPrioritySupport: false,
        hasAdvancedAnalytics: false,
        hasApprovalWorkflows: false,
        hasInbox: false,
        hasContentQueue: false,
        hasRssImport: false,
        hasPremiumChannels: false,
      },
    },
    {
      slug: 'creator-pro',
      name: 'Creator',
      accountType: 'creator',
      tier: 'starter',
      description: 'Unlimited posting, the queue, and your inbox in one place.',
      monthly: 6,
      yearly: 60,
      users: 1,
      accounts: 5,
      clients: 0,
      order: 20,
      popular: true,
      trialDays: 14,
      limits: { maxQueuedPosts: -1, aiCreditsPerMonth: 100, storageGb: 10, analyticsDays: 90 },
      capabilities: {
        hasApiAccess: false,
        hasWhiteLabel: false,
        hasPrioritySupport: false,
        hasAdvancedAnalytics: true,
        hasApprovalWorkflows: false,
        hasInbox: true,
        hasContentQueue: true,
        hasRssImport: true,
        hasPremiumChannels: true,
      },
    },

    // ---- Company -----------------------------------------------------------
    {
      slug: 'company-free',
      name: 'Free',
      accountType: 'company',
      tier: 'free',
      description: 'Try it properly: two channels, no card.',
      monthly: 0,
      yearly: 0,
      users: 1,
      accounts: 2,
      clients: 0,
      order: 10,
      popular: false,
      trialDays: 0,
      limits: { maxQueuedPosts: 10, aiCreditsPerMonth: 10, storageGb: 1, analyticsDays: 7 },
      capabilities: {
        hasApiAccess: false,
        hasWhiteLabel: false,
        hasPrioritySupport: false,
        hasAdvancedAnalytics: false,
        hasApprovalWorkflows: false,
        hasInbox: false,
        hasContentQueue: false,
        hasRssImport: false,
        hasPremiumChannels: false,
      },
    },
    {
      slug: 'company-starter',
      name: 'Starter',
      accountType: 'company',
      tier: 'starter',
      description: 'For a small team that posts every day.',
      monthly: 15,
      yearly: 150,
      users: 3,
      accounts: 6,
      clients: 0,
      order: 20,
      popular: true,
      trialDays: 14,
      limits: { maxQueuedPosts: -1, aiCreditsPerMonth: 200, storageGb: 25, analyticsDays: 365 },
      capabilities: {
        hasApiAccess: false,
        hasWhiteLabel: false,
        hasPrioritySupport: false,
        hasAdvancedAnalytics: true,
        hasApprovalWorkflows: false,
        hasInbox: true,
        hasContentQueue: true,
        hasRssImport: true,
        hasPremiumChannels: true,
      },
    },
    {
      slug: 'company-professional',
      name: 'Growth',
      accountType: 'company',
      tier: 'professional',
      description: 'Approvals, the API, and reporting your clients can keep.',
      monthly: 39,
      yearly: 390,
      users: 8,
      accounts: 15,
      clients: 0,
      order: 30,
      popular: false,
      trialDays: 14,
      limits: { maxQueuedPosts: -1, aiCreditsPerMonth: 750, storageGb: 100, analyticsDays: -1 },
      capabilities: {
        hasApiAccess: true,
        hasWhiteLabel: false,
        hasPrioritySupport: true,
        hasAdvancedAnalytics: true,
        hasApprovalWorkflows: true,
        hasInbox: true,
        hasContentQueue: true,
        hasRssImport: true,
        hasPremiumChannels: true,
      },
    },
    {
      slug: 'company-enterprise',
      name: 'Scale',
      accountType: 'company',
      tier: 'enterprise',
      description: 'Your own branding, no limits, and someone to call.',
      monthly: 79,
      yearly: 790,
      users: -1,
      accounts: 40,
      clients: 0,
      order: 40,
      popular: false,
      trialDays: 30,
      limits: { maxQueuedPosts: -1, aiCreditsPerMonth: 2500, storageGb: 500, analyticsDays: -1 },
      capabilities: {
        hasApiAccess: true,
        hasWhiteLabel: true,
        hasPrioritySupport: true,
        hasAdvancedAnalytics: true,
        hasApprovalWorkflows: true,
        hasInbox: true,
        hasContentQueue: true,
        hasRssImport: true,
        hasPremiumChannels: true,
      },
    },

    // ---- Agency ------------------------------------------------------------
    {
      slug: 'agency-starter',
      name: 'Agency Starter',
      accountType: 'agency',
      tier: 'starter',
      description: 'Five clients, their approvals, and one calendar.',
      monthly: 49,
      yearly: 490,
      users: 5,
      accounts: 20,
      clients: 5,
      order: 20,
      popular: false,
      trialDays: 14,
      limits: { maxQueuedPosts: -1, aiCreditsPerMonth: 500, storageGb: 100, analyticsDays: 365 },
      capabilities: {
        hasApiAccess: false,
        hasWhiteLabel: false,
        hasPrioritySupport: false,
        hasAdvancedAnalytics: true,
        hasApprovalWorkflows: true,
        hasInbox: true,
        hasContentQueue: true,
        hasRssImport: true,
        hasPremiumChannels: true,
      },
    },
    {
      slug: 'agency-professional',
      name: 'Agency Pro',
      accountType: 'agency',
      tier: 'professional',
      description: 'Your branding on it, and twenty clients under it.',
      monthly: 119,
      yearly: 1190,
      users: 15,
      accounts: 60,
      clients: 20,
      order: 30,
      popular: true,
      trialDays: 14,
      limits: { maxQueuedPosts: -1, aiCreditsPerMonth: 2000, storageGb: 250, analyticsDays: -1 },
      capabilities: {
        hasApiAccess: true,
        hasWhiteLabel: true,
        hasPrioritySupport: true,
        hasAdvancedAnalytics: true,
        hasApprovalWorkflows: true,
        hasInbox: true,
        hasContentQueue: true,
        hasRssImport: true,
        hasPremiumChannels: true,
      },
    },
    {
      slug: 'agency-enterprise',
      name: 'Agency Scale',
      accountType: 'agency',
      tier: 'enterprise',
      description: 'No ceilings, and support that answers.',
      monthly: 249,
      yearly: 2490,
      users: -1,
      accounts: -1,
      clients: -1,
      order: 40,
      popular: false,
      trialDays: 30,
      limits: { maxQueuedPosts: -1, aiCreditsPerMonth: 10000, storageGb: 1000, analyticsDays: -1 },
      capabilities: {
        hasApiAccess: true,
        hasWhiteLabel: true,
        hasPrioritySupport: true,
        hasAdvancedAnalytics: true,
        hasApprovalWorkflows: true,
        hasInbox: true,
        hasContentQueue: true,
        hasRssImport: true,
        hasPremiumChannels: true,
      },
    },
  ];

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const plan of RepriceSubscriptionPlans1775524000000.PLANS) {
      // Upserted by slug: existing subscriptions point at these rows, so they are
      // updated in place rather than replaced. Deleting and recreating would
      // orphan every paying customer's subscription.
      await queryRunner.query(
        `
        INSERT INTO "subscription_plans" (
          "name", "slug", "description", "tier", "account_type",
          "price_monthly", "price_yearly", "is_popular", "max_users",
          "max_posts_per_month", "max_social_accounts", "max_clients",
          "limits", "capabilities", "display_order", "trial_days", "is_active"
        )
        VALUES ($1, $2, $3, $4::"public"."subscription_plans_tier_enum", $5,
                $6, $7, $8, $9, -1, $10, $11, $12::jsonb, $13::jsonb, $14, $15, true)
        ON CONFLICT ("slug") DO UPDATE SET
          "name" = EXCLUDED."name",
          "description" = EXCLUDED."description",
          "tier" = EXCLUDED."tier",
          "account_type" = EXCLUDED."account_type",
          "price_monthly" = EXCLUDED."price_monthly",
          "price_yearly" = EXCLUDED."price_yearly",
          "is_popular" = EXCLUDED."is_popular",
          "max_users" = EXCLUDED."max_users",
          "max_posts_per_month" = -1,
          "max_social_accounts" = EXCLUDED."max_social_accounts",
          "max_clients" = EXCLUDED."max_clients",
          "limits" = EXCLUDED."limits",
          "capabilities" = EXCLUDED."capabilities",
          "display_order" = EXCLUDED."display_order",
          "trial_days" = EXCLUDED."trial_days",
          "is_active" = true
        `,
        [
          plan.name,
          plan.slug,
          plan.description,
          plan.tier,
          plan.accountType,
          plan.monthly,
          plan.yearly,
          plan.popular,
          plan.users,
          plan.accounts,
          plan.clients,
          JSON.stringify({ ...plan.limits, maxUsers: plan.users, maxClients: plan.clients, maxSocialAccounts: plan.accounts, maxPostsPerMonth: -1 }),
          JSON.stringify(plan.capabilities),
          plan.order,
          plan.trialDays,
        ],
      );
    }
  }

  public async down(): Promise<void> {
    // Prices are not rolled back automatically: customers are on these plans now,
    // and quietly restoring old numbers would change what people are charged.
  }
}
