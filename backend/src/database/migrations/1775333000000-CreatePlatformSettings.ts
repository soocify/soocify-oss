import { MigrationInterface, QueryRunner } from "typeorm";

export class CreatePlatformSettings1775333000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE "platform_settings" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "key" varchar(100) NOT NULL UNIQUE,
                "value" text,
                "description" varchar(255),
                "updated_by_user_id" uuid,
                CONSTRAINT "PK_platform_settings" PRIMARY KEY ("id")
            )
        `);
        await queryRunner.query(`CREATE UNIQUE INDEX "idx_platform_settings_key" ON "platform_settings" ("key")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."idx_platform_settings_key"`);
        await queryRunner.query(`DROP TABLE "platform_settings"`);
    }

}
