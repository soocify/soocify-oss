import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateAccountMetricSnapshots1775340000001 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE "account_metric_snapshots" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "social_account_id" uuid NOT NULL,
                "organization_id" uuid NOT NULL,
                "platform" character varying(50) NOT NULL,
                "followers" integer,
                "following" integer,
                "posts_count" integer,
                "views" bigint,
                "likes" bigint,
                "captured_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "raw" jsonb DEFAULT '{}',
                CONSTRAINT "PK_account_metric_snapshots" PRIMARY KEY ("id")
            )
        `);

        await queryRunner.query(`
            ALTER TABLE "account_metric_snapshots"
            ADD CONSTRAINT "FK_metric_snapshots_social_account"
            FOREIGN KEY ("social_account_id") REFERENCES "social_accounts"("id")
            ON DELETE CASCADE
        `);

        await queryRunner.query(
            `CREATE INDEX "idx_metric_snapshots_account_captured" ON "account_metric_snapshots" ("social_account_id", "captured_at")`,
        );
        await queryRunner.query(
            `CREATE INDEX "idx_metric_snapshots_org_captured" ON "account_metric_snapshots" ("organization_id", "captured_at")`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX IF EXISTS "idx_metric_snapshots_org_captured"`);
        await queryRunner.query(`DROP INDEX IF EXISTS "idx_metric_snapshots_account_captured"`);
        await queryRunner.query(`DROP TABLE IF EXISTS "account_metric_snapshots"`);
    }

}
