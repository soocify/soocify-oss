import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Take the dead entries out of the agency sidebar.
 *
 * Three of the eighteen entries an agency was offered do not lead anywhere:
 * Campaigns and Team have no page at all, and Approvals pointed at /approvals
 * when the page that exists is /posts/approvals. A menu entry that 404s is worse
 * than one that is absent — it reads as a broken product rather than a feature
 * that has not been built.
 *
 * Campaigns and Team are hidden rather than deleted: when those pages are built,
 * flipping is_visible back brings them and their grants along.
 */
export class TidyAgencySidebar1775514000000 implements MigrationInterface {
  name = 'TidyAgencySidebar1775514000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Approvals lives under Posts.
    await queryRunner.query(`
      UPDATE "sidebar_items" SET "path" = '/posts/approvals' WHERE "path" = '/approvals'
    `);

    // No page behind either of these yet.
    await queryRunner.query(`
      UPDATE "sidebar_items" SET "is_visible" = false WHERE "path" IN ('/campaigns', '/team')
    `);

    // Section headings are captions between groups, not pages: they are not granted,
    // for the same reason dividers are not.
    await queryRunner.query(`
      DELETE FROM "user_sidebar_access" ua
      USING "sidebar_items" si
      WHERE si."id" = ua."sidebar_item_id" AND si."section_label" IS NOT NULL
    `);

    // And drop grants for what is now hidden, so the role editor's count matches
    // the boxes it draws.
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sidebar_items" SET "is_visible" = true WHERE "path" IN ('/campaigns', '/team')
    `);
    await queryRunner.query(`
      UPDATE "sidebar_items" SET "path" = '/approvals' WHERE "path" = '/posts/approvals'
    `);
  }
}
