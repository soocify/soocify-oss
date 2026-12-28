import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Undo the one-off 6-month trial grant (SixMonthTrialForExistingAccounts): put every
 * account still on that grant back on its own plan's trial, counted from today.
 *
 * The grant is recognised by what it left behind: no Stripe customer and a trial that
 * ends more than 60 days out, longer than any plan's own trial (14 or 30 days). Paying
 * accounts and everyone on a normal trial are untouched. The original trial dates were
 * never kept, so this cannot restore them — it starts a fresh plan-length trial, and an
 * account whose plan has no trial days falls to its free plan (or lapses) right away.
 */
export class ResetSixMonthTrialsToPlanTrials1775769000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            WITH upd AS (
                UPDATE subscriptions s
                   SET trial_ends_at = now() + make_interval(days => p.trial_days),
                       current_period_start = now(),
                       current_period_end = now() + make_interval(days => p.trial_days)
                  FROM subscription_plans p
                 WHERE p.id = s.plan_id
                   AND s.stripe_customer_id IS NULL
                   AND s.status::text NOT IN ('cancelled', 'refunded')
                   AND s.trial_ends_at > now() + interval '60 days'
             RETURNING s.organization_id, s.trial_ends_at
            )
            UPDATE organizations o
               SET trial_start_date = now(),
                   trial_end_date = u.trial_ends_at
              FROM upd u
             WHERE o.id = u.organization_id
        `);
    }

    public async down(): Promise<void> {
        // The previous trial dates are not kept, so there is nothing to restore.
    }

}
