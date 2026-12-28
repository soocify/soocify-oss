import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Give every existing account that has not paid a fresh 6-month free trial of a
 * paid plan, starting now — the same deal new signups get.
 *
 * Covered: subscriptions with no Stripe customer, not cancelled/refunded, that are
 * either on a trial (running or ended) or on a free plan (price 0, no trial days). A free-plan account
 * trials its type's cheapest paid plan and drops back to free when the trial
 * ends. Paying accounts (Stripe customer, or a paid manual invoice, which clears
 * trial_ends_at) are left alone, as are client and platform organizations.
 */
export class SixMonthTrialForExistingAccounts1775764000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            WITH targets AS (
                SELECT s.id,
                       COALESCE(
                           CASE WHEN NOT (p.price_monthly = 0 AND p.trial_days = 0) THEN p.id END,
                           (SELECT p2.id FROM subscription_plans p2
                             WHERE p2.account_type = o.account_type
                               AND p2.is_active AND p2.price_monthly > 0
                             ORDER BY p2.display_order LIMIT 1)
                       ) AS plan_id
                  FROM subscriptions s
                  JOIN organizations o ON o.id = s.organization_id
                  LEFT JOIN subscription_plans p ON p.id = s.plan_id
                 WHERE o.account_type NOT IN ('client', 'platform')
                   AND s.stripe_customer_id IS NULL
                   AND s.status::text NOT IN ('cancelled', 'refunded')
                   AND (s.trial_ends_at IS NOT NULL OR (p.price_monthly = 0 AND p.trial_days = 0))
            ),
            upd AS (
                UPDATE subscriptions s
                   SET plan_id = t.plan_id,
                       status = 'active',
                       trial_ends_at = now() + interval '6 months',
                       current_period_start = now(),
                       current_period_end = now() + interval '6 months'
                  FROM targets t
                 WHERE s.id = t.id AND t.plan_id IS NOT NULL
             RETURNING s.organization_id, s.plan_id, s.trial_ends_at
            )
            UPDATE organizations o
               SET is_on_trial = true,
                   subscription_status = 'trial',
                   trial_start_date = now(),
                   trial_end_date = u.trial_ends_at,
                   selected_plan = p.slug
              FROM upd u
              JOIN subscription_plans p ON p.id = u.plan_id
             WHERE o.id = u.organization_id
        `);
    }

    public async down(): Promise<void> {
        // One-off grant; the previous trial dates are not kept, so there is nothing to restore.
    }

}
