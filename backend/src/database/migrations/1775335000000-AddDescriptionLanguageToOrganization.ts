import { MigrationInterface, QueryRunner } from "typeorm";

export class AddDescriptionLanguageToOrganization1775335000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "description" text`);
        await queryRunner.query(`ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "language" varchar(10) DEFAULT 'en'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "organizations" DROP COLUMN IF EXISTS "language"`);
        await queryRunner.query(`ALTER TABLE "organizations" DROP COLUMN IF EXISTS "description"`);
    }

}
