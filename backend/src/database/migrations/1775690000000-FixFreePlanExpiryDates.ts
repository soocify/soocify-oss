import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Un-expire organizations that were wrongly marked expired while on a free plan.
 *
 * applyFreePlan/adminAssignPlan used to set a real currentPeriodEnd one billing
 * cycle out even for $0 plans, instead of leaving it null as the entity's own
 * contract requires ("null means does not lapse"). The nightly renewal cron
 * then flipped any such org to subscriptionStatus = 'expired' once that date
 * passed, though there was never anything to renew or pay. That write path is
 * fixed; this backfills the organizations and subscriptions it already hit.
 *
 * Scope is strictly free plans: a subscription counts as free only when its
 * own billing cycle's price on its current plan is 0. Anything on a paid plan
 * — including a genuinely lapsed one — is left untouched.
 */
export class FixFreePlanExpiryDates1775690000000 implements MigrationInterface {
  name = 'FixFreePlanExpiryDates1775690000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "subscriptions" s
      SET "current_period_end" = NULL,
          "grace_period_ends_at" = NULL,
          "trial_ends_at" = NULL
      FROM "subscription_plans" p
      WHERE s."plan_id" = p."id"
        AND (
          (s."billing_cycle" = 'yearly' AND p."price_yearly" = 0)
          OR (s."billing_cycle" = 'monthly' AND p."price_monthly" = 0)
        )
        AND s."current_period_end" IS NOT NULL;
    `);

    await queryRunner.query(`
      UPDATE "organizations" o
      SET "subscription_status" = 'active',
          "subscription_end_date" = NULL,
          "trial_end_date" = NULL,
          "is_on_trial" = false
      FROM "subscriptions" s
      JOIN "subscription_plans" p ON p."id" = s."plan_id"
      WHERE o."id" = s."organization_id"
        AND o."subscription_status" = 'expired'
        AND (
          (s."billing_cycle" = 'yearly' AND p."price_yearly" = 0)
          OR (s."billing_cycle" = 'monthly' AND p."price_monthly" = 0)
        );
    `);
  }

  public async down(): Promise<void> {
    // Not reversible: the prior currentPeriodEnd/subscriptionEndDate values
    // were wrong by construction (that's what this migration fixes), so there
    // is nothing correct to restore them to.
  }
}
