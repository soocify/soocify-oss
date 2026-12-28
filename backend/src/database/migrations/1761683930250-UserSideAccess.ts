import { MigrationInterface, QueryRunner } from "typeorm";

export class UserSideAccess1761683930250 implements MigrationInterface {
    name = 'UserSideAccess1761683930250'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "user_sidebar_access" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "user_id" uuid NOT NULL, "sidebar_item_id" uuid NOT NULL, "granted_by" uuid, "granted_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "UQ_59376502b2522ba7076233f275b" UNIQUE ("user_id", "sidebar_item_id"), CONSTRAINT "PK_84bd616134f2432520eab396651" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "idx_user_sidebar_access_sidebar_item" ON "user_sidebar_access" ("sidebar_item_id") `);
        await queryRunner.query(`CREATE INDEX "idx_user_sidebar_access_user" ON "user_sidebar_access" ("user_id") `);
        await queryRunner.query(`ALTER TABLE "user_sidebar_access" ADD CONSTRAINT "FK_55c74f5a33523ec6aa1561c063d" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "user_sidebar_access" ADD CONSTRAINT "FK_fe5c716669ae3657d0bc94dfa9d" FOREIGN KEY ("sidebar_item_id") REFERENCES "sidebar_items"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "user_sidebar_access" ADD CONSTRAINT "FK_a4dbcfab241595ea013839eac07" FOREIGN KEY ("granted_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "user_sidebar_access" DROP CONSTRAINT "FK_a4dbcfab241595ea013839eac07"`);
        await queryRunner.query(`ALTER TABLE "user_sidebar_access" DROP CONSTRAINT "FK_fe5c716669ae3657d0bc94dfa9d"`);
        await queryRunner.query(`ALTER TABLE "user_sidebar_access" DROP CONSTRAINT "FK_55c74f5a33523ec6aa1561c063d"`);
        await queryRunner.query(`DROP INDEX "public"."idx_user_sidebar_access_user"`);
        await queryRunner.query(`DROP INDEX "public"."idx_user_sidebar_access_sidebar_item"`);
        await queryRunner.query(`DROP TABLE "user_sidebar_access"`);
    }

}
