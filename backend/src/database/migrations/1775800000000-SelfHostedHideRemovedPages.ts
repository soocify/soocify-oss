import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The self-hosted edition has no billing, marketplace, advocacy, community or
 * platform-admin pages. Their menu entries are seeded by earlier migrations, so
 * hide them here rather than leave links to pages that do not exist.
 */
const REMOVED = [
  '/billing',
  '/subscribe',
  '/advocacy',
  '/creators',
  '/briefs',
  '/engagements',
  '/find-work',
  '/community',
  '/community-feed',
];

export class SelfHostedHideRemovedPages1775800000000 implements MigrationInterface {
  name = 'SelfHostedHideRemovedPages1775800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "sidebar_items" SET "is_visible" = false
        WHERE "path" = ANY($1) OR "path" LIKE '/admin%' OR "path" LIKE '/platform-admin%'`,
      [REMOVED],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "sidebar_items" SET "is_visible" = true
        WHERE "path" = ANY($1) OR "path" LIKE '/admin%' OR "path" LIKE '/platform-admin%'`,
      [REMOVED],
    );
  }
}
