import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Put invite-created personal workspaces on Company Starter.
 *
 * InvitedAccountsService created a company workspace for anyone who accepted an
 * invitation without an account, but no subscription. Every plan-limit check
 * then threw "No subscription found", so the workspace could not post, connect
 * a channel or invite anyone. New ones now start on Starter; this backfills the
 * ones already made.
 *
 * Scoped to company organizations with no subscription row and no selected
 * plan — the exact shape that path left. A signup always records a selected
 * plan, so nothing created another way is touched. The trial starts now: one
 * dated from creation would already have run out for most of them.
 */
export class BackfillInvitedWorkspaceSubscriptions1775710000000 implements MigrationInterface {
  name = 'BackfillInvitedWorkspaceSubscriptions1775710000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const [plan] = await queryRunner.query(
      `SELECT "id", "slug", COALESCE("trial_days", 14) AS "trial_days"
       FROM "subscription_plans" WHERE "slug" = 'company-starter' AND "is_active" = true LIMIT 1`,
    );

    if (!plan) return;

    const orphans: { id: string }[] = await queryRunner.query(`
      SELECT o."id" FROM "organizations" o
      WHERE o."account_type" = 'company'
        AND o."selected_plan" IS NULL
        AND NOT EXISTS (SELECT 1 FROM "subscriptions" s WHERE s."organization_id" = o."id")
    `);

    if (orphans.length === 0) return;

    const ids = orphans.map(o => o.id);
    const trialEnd = `now() + make_interval(days => ${Number(plan.trial_days)})`;

    await queryRunner.query(
      `INSERT INTO "subscriptions"
         ("organization_id", "plan_id", "billing_cycle", "status",
          "trial_ends_at", "current_period_start", "current_period_end", "cancel_at_period_end")
       SELECT id, $2, 'monthly', 'active', ${trialEnd}, now(), ${trialEnd}, false
       FROM unnest($1::uuid[]) AS id`,
      [ids, plan.id],
    );

    await queryRunner.query(
      `UPDATE "organizations"
       SET "selected_plan" = $2,
           "plan_type" = 'company',
           "trial_start_date" = now(),
           "trial_end_date" = ${trialEnd},
           "is_on_trial" = true,
           "subscription_status" = 'trial'
       WHERE "id" = ANY($1::uuid[])`,
      [ids, plan.slug],
    );
  }

  public async down(): Promise<void> {
    // Not reversed: removing the subscription would lock these workspaces out again.
  }
}
