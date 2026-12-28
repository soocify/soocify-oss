import { MigrationInterface, QueryRunner } from "typeorm";

export class AddCountryToOrganization1775330000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "country" varchar(2)`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "organizations" DROP COLUMN IF EXISTS "country"`);
    }

}
