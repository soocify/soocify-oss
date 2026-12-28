import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sidebar rows list the account types allowed to see them, so a brand new type
 * would otherwise sign in to an empty menu.
 *
 * Creators get everything a company sees except client management, which is an
 * agency concept.
 */
export class AllowCreatorSidebarItems1775503000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_account_types" = "allowed_account_types" || '["creator"]'::jsonb
      WHERE "allowed_account_types" @> '["company"]'::jsonb
        AND NOT ("allowed_account_types" @> '["creator"]'::jsonb)
        AND COALESCE("path", '') NOT LIKE '%client%'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sidebar_items"
      SET "allowed_account_types" = (
        SELECT COALESCE(jsonb_agg(value), '[]'::jsonb)
        FROM jsonb_array_elements("allowed_account_types") AS value
        WHERE value <> '"creator"'::jsonb
      )
      WHERE "allowed_account_types" @> '["creator"]'::jsonb
    `);
  }
}
