import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adjust the plans against what Buffer and SocialBee actually offer.
 *
 * Two gaps showed up when their pricing was put side by side with ours:
 *
 * Buffer's free plan carries three channels and ten queued posts *per channel*.
 * Ours carried two and ten in total, which reads as meaner for no saving — every
 * channel except X is free for us to serve, so the limit was arbitrary.
 *
 * SocialBee sells on content categories (10 / 50 / unlimited) and content sources
 * (10 / 30 / unlimited). We shipped both features and metered neither, so the
 * queue and RSS import — the two things that most reward a bigger plan — were
 * unlimited even on free.
 */
export class AlignPlansWithMarket1775525000000 implements MigrationInterface {
  name = 'AlignPlansWithMarket1775525000000';

  /** slug → what changes. -1 is unlimited throughout. */
  private static readonly ADJUSTMENTS: Record<
    string,
    { channels?: number; queuedPerChannel: number; categories: number; feeds: number }
  > = {
    'creator-free': { channels: 3, queuedPerChannel: 10, categories: 2, feeds: 1 },
    'creator-pro': { queuedPerChannel: -1, categories: 10, feeds: 10 },
    'company-free': { channels: 3, queuedPerChannel: 10, categories: 2, feeds: 1 },
    'company-starter': { queuedPerChannel: -1, categories: 10, feeds: 10 },
    'company-professional': { queuedPerChannel: -1, categories: 50, feeds: 30 },
    'company-enterprise': { queuedPerChannel: -1, categories: -1, feeds: -1 },
    'agency-starter': { queuedPerChannel: -1, categories: 25, feeds: 20 },
    'agency-professional': { queuedPerChannel: -1, categories: -1, feeds: -1 },
    'agency-enterprise': { queuedPerChannel: -1, categories: -1, feeds: -1 },
  };

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [slug, change] of Object.entries(AlignPlansWithMarket1775525000000.ADJUSTMENTS)) {
      await queryRunner.query(
        `
        UPDATE "subscription_plans"
        SET
          "max_social_accounts" = COALESCE($2, "max_social_accounts"),
          "limits" = "limits"
            || jsonb_build_object(
                 'maxQueuedPostsPerChannel', $3::int,
                 'maxCategories', $4::int,
                 'maxFeeds', $5::int
               )
            || CASE WHEN $2::int IS NULL THEN '{}'::jsonb
                    ELSE jsonb_build_object('maxSocialAccounts', $2::int) END
        WHERE "slug" = $1
        `,
        [slug, change.channels ?? null, change.queuedPerChannel, change.categories, change.feeds],
      );
    }

    // The old flat queue limit is replaced by the per-channel one, so it does not
    // sit there contradicting it.
    await queryRunner.query(`
      UPDATE "subscription_plans" SET "limits" = "limits" - 'maxQueuedPosts'
    `);
  }

  public async down(): Promise<void> {
    // Not reversed: these are the limits customers signed up under now.
  }
}
