import { MigrationInterface, QueryRunner } from 'typeorm';

/** The creator directory, for the account types that hire. */
export class AddCreatorDirectorySidebar1775536000000 implements MigrationInterface {
  name = 'AddCreatorDirectorySidebar1775536000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "sidebar_items"
        ("label", "path", "icon_name", "sort_order", "allowed_account_types", "required_permission", "description")
      SELECT 'Find creators', '/creators', 'Groups', 16,
             '["company", "agency"]'::jsonb, 'briefs:read',
             'Browse creators taking work, with the reach they have connected'
      WHERE NOT EXISTS (SELECT 1 FROM "sidebar_items" WHERE "path" = '/creators')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sidebar_items" WHERE "path" = '/creators'`);
  }
}
