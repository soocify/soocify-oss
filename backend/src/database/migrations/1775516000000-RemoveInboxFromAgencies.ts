import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The inbox is not part of the agency menu.
 *
 * It shipped offered to every account type (an empty allowed list means "anyone"),
 * which put it in front of agencies too. Naming the three types that keep it is
 * clearer than leaving the list empty and meaning "all but one".
 */
export class RemoveInboxFromAgencies1775516000000 implements MigrationInterface {
  name = 'RemoveInboxFromAgencies1775516000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_account_types" = '["platform", "company", "creator"]'::jsonb
      WHERE "path" = '/inbox'
    `);

    await queryRunner.query(`
      DELETE FROM "user_sidebar_access" ua
      USING "sidebar_items" si, "users" u, "organizations" o
      WHERE si."id" = ua."sidebar_item_id"
        AND u."id" = ua."user_id"
        AND o."id" = u."organization_id"
        AND si."path" = '/inbox'
        AND o."account_type" = 'agency'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sidebar_items" SET "allowed_account_types" = '[]'::jsonb WHERE "path" = '/inbox'
    `);
  }
}
