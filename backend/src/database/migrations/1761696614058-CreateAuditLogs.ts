import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateAuditLogs1761696614058 implements MigrationInterface {
    name = 'CreateAuditLogs1761696614058'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE "audit_logs" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "action" character varying(100) NOT NULL,
                "entity_type" character varying(50) NOT NULL,
                "entity_id" uuid NOT NULL,
                "admin_id" uuid,
                "details" jsonb,
                "ip_address" character varying(50),
                "user_agent" character varying(255),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "PK_audit_logs_id" PRIMARY KEY ("id")
            )
        `);

        await queryRunner.query(`
            CREATE INDEX "idx_audit_logs_action" ON "audit_logs" ("action")
        `);

        await queryRunner.query(`
            CREATE INDEX "idx_audit_logs_entity_type" ON "audit_logs" ("entity_type")
        `);

        await queryRunner.query(`
            CREATE INDEX "idx_audit_logs_entity_id" ON "audit_logs" ("entity_id")
        `);

        await queryRunner.query(`
            CREATE INDEX "idx_audit_logs_admin_id" ON "audit_logs" ("admin_id")
        `);

        await queryRunner.query(`
            CREATE INDEX "idx_audit_logs_created_at" ON "audit_logs" ("created_at")
        `);

        await queryRunner.query(`
            COMMENT ON TABLE "audit_logs" IS 'Tracks all platform admin actions for compliance and security'
        `);

        await queryRunner.query(`
            COMMENT ON COLUMN "audit_logs"."action" IS 'Action performed (e.g., SUSPEND_ORGANIZATION, ACTIVATE_USER)'
        `);

        await queryRunner.query(`
            COMMENT ON COLUMN "audit_logs"."entity_type" IS 'Type of entity affected (e.g., organization, user, subscription)'
        `);

        await queryRunner.query(`
            COMMENT ON COLUMN "audit_logs"."entity_id" IS 'ID of the affected entity'
        `);

        await queryRunner.query(`
            COMMENT ON COLUMN "audit_logs"."admin_id" IS 'ID of the platform admin who performed the action'
        `);

        await queryRunner.query(`
            COMMENT ON COLUMN "audit_logs"."details" IS 'Additional context and metadata about the action'
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."idx_audit_logs_created_at"`);
        await queryRunner.query(`DROP INDEX "public"."idx_audit_logs_admin_id"`);
        await queryRunner.query(`DROP INDEX "public"."idx_audit_logs_entity_id"`);
        await queryRunner.query(`DROP INDEX "public"."idx_audit_logs_entity_type"`);
        await queryRunner.query(`DROP INDEX "public"."idx_audit_logs_action"`);
        await queryRunner.query(`DROP TABLE "audit_logs"`);
    }
}
