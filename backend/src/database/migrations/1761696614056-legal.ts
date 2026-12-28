import { MigrationInterface, QueryRunner } from "typeorm";

export class Legal1761696614056 implements MigrationInterface {
    name = 'Legal1761696614056'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TYPE "public"."legal_documents_type_enum" AS ENUM('terms_and_conditions', 'privacy_policy')`);
        await queryRunner.query(`CREATE TABLE "legal_documents" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "type" "public"."legal_documents_type_enum" NOT NULL, "content" text NOT NULL, "version" character varying(255) NOT NULL, "isActive" boolean NOT NULL DEFAULT true, "effectiveDate" TIMESTAMP, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedBy" uuid, CONSTRAINT "UQ_910a98624cb5b53f2713173dc5a" UNIQUE ("type"), CONSTRAINT "PK_846b11262368906ded5d26ac271" PRIMARY KEY ("id"))`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "legal_documents"`);
        await queryRunner.query(`DROP TYPE "public"."legal_documents_type_enum"`);
    }

}
