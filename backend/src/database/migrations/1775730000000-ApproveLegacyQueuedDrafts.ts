import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Queued drafts from before posts could be created as approved.
 *
 * The content queue used to pick up DRAFT posts as well as APPROVED ones, which
 * published queued drafts nobody had reviewed. It now takes APPROVED only. But
 * until 2026-10-09 (commit 681e6af) every post was created as DRAFT, queued or
 * not, so a draft queued before then is not "waiting on review" — it is simply
 * from before the APPROVED status existed. Those become APPROVED, so they keep
 * publishing exactly as they do today.
 *
 * Drafts queued after that date were created as DRAFT on purpose, because their
 * author needs approval, and are left alone to wait for it.
 *
 * If that commit reached production after 2026-10-09, move the cutoff to the
 * deploy date: drafts created in between came from authors who needed no approval.
 */
export class ApproveLegacyQueuedDrafts1775730000000 implements MigrationInterface {
  name = 'ApproveLegacyQueuedDrafts1775730000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "posts"
         SET "status" = 'approved'
       WHERE "status" = 'draft'
         AND "category_id" IS NOT NULL
         AND "is_template" = false
         AND "created_at" < '2026-10-09'
    `);
  }

  public async down(): Promise<void> {
    // Not reversible: after this runs, nothing tells these posts apart from ones
    // approved since. Leaving them approved is harmless.
  }
}
