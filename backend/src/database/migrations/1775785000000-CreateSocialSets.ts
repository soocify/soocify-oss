import { MigrationInterface, QueryRunner } from 'typeorm';

/** Social Sets: saved groups of accounts to post to together. */
export class CreateSocialSets1775785000000 implements MigrationInterface {
  name = 'CreateSocialSets1775785000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "social_sets" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
        "client_id" uuid NULL,
        "name" varchar(80) NOT NULL,
        "color" varchar(20) NOT NULL DEFAULT '#F97316',
        "emoji" varchar(8) NULL,
        "account_ids" uuid[] NOT NULL DEFAULT '{}',
        "sort_order" int NOT NULL DEFAULT 0,
        "created_by_id" uuid NULL,
        CONSTRAINT "PK_social_sets" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "idx_social_sets_org" ON "social_sets" ("organization_id")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "social_sets"`);
  }
}
