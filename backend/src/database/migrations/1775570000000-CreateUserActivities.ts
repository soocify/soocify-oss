import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * What each account did, readable by that account whatever its role.
 *
 * `audit_logs` only ever recorded super administrators, so an owner or a
 * creator had no way to see their own history — which is the view people
 * actually ask for after something changes unexpectedly.
 *
 * The index is on (user_id, created_at) because every read is "my activity,
 * newest first" and there is no other access pattern. Rows are pruned on a
 * schedule: this records every mutation, so it grows with traffic.
 */
export class CreateUserActivities1775570000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "user_activities" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "user_id" uuid NOT NULL,
                "method" varchar(10) NOT NULL,
                "path" varchar(200) NOT NULL,
                "action" varchar(220) NOT NULL,
                "entity_type" varchar(60),
                "entity_id" varchar(100),
                "status_code" integer,
                "ip_address" inet,
                "user_agent" varchar(300),
                "details" jsonb,
                CONSTRAINT "PK_user_activities" PRIMARY KEY ("id"),
                CONSTRAINT "FK_user_activities_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
            )
        `);
        await queryRunner.query(`
            CREATE INDEX IF NOT EXISTS "idx_user_activities_user_created"
                ON "user_activities" ("user_id", "created_at" DESC)
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX IF EXISTS "idx_user_activities_user_created"`);
        await queryRunner.query(`DROP TABLE IF EXISTS "user_activities"`);
    }
}
