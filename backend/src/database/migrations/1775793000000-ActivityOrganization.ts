import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Which workspace each recorded action happened in, so a workspace owner can read
 * their own organization's activity. Rows written before this have no workspace
 * and stay visible only to the person who did them.
 */
export class ActivityOrganization1775793000000 implements MigrationInterface {
  name = 'ActivityOrganization1775793000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user_activities" ADD COLUMN IF NOT EXISTS "organization_id" uuid NULL`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_user_activities_org_created" ON "user_activities" ("organization_id", "created_at" DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_user_activities_org_created"`);
    await queryRunner.query(`ALTER TABLE "user_activities" DROP COLUMN IF EXISTS "organization_id"`);
  }
}
