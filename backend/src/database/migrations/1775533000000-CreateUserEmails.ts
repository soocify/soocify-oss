import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Addresses belonging to a user account.
 *
 * `users.email` stays the sign-in address and remains the source of truth for
 * authentication; this table holds it as the primary row plus any additional
 * verified contact addresses. Keeping both in step means nothing that already
 * reads `users.email` has to change.
 */
export class CreateUserEmails1775533000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE "user_emails" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "user_id" uuid NOT NULL,
                "email" varchar(255) NOT NULL,
                "is_primary" boolean NOT NULL DEFAULT false,
                "is_verified" boolean NOT NULL DEFAULT false,
                "verification_token" varchar(255),
                "verification_expires_at" TIMESTAMP WITH TIME ZONE,
                "verification_sent_at" TIMESTAMP WITH TIME ZONE,
                "verified_at" TIMESTAMP WITH TIME ZONE,
                "label" varchar(50),
                CONSTRAINT "PK_user_emails" PRIMARY KEY ("id"),
                CONSTRAINT "FK_user_emails_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
            )
        `);

        // One account per address, compared case-insensitively: "Bibash@x.com" and
        // "bibash@x.com" are the same mailbox and must not both exist.
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_user_emails_email" ON "user_emails" (LOWER("email"))`,
        );
        // Exactly one primary per user is a database rule, not a convention the
        // service is trusted to keep.
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_user_emails_primary" ON "user_emails" ("user_id") WHERE "is_primary"`,
        );
        await queryRunner.query(`CREATE INDEX "idx_user_emails_user" ON "user_emails" ("user_id")`);
        await queryRunner.query(
            `CREATE INDEX "idx_user_emails_token" ON "user_emails" ("verification_token")`,
        );

        // Backfill: every existing sign-in address becomes that account's primary row,
        // carrying over whatever verification state the account already had.
        await queryRunner.query(`
            INSERT INTO "user_emails" ("user_id", "email", "is_primary", "is_verified", "verified_at")
            SELECT "id", "email", true, COALESCE("is_verified", false), "created_at"
            FROM "users"
            WHERE "email" IS NOT NULL
            ON CONFLICT DO NOTHING
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."idx_user_emails_token"`);
        await queryRunner.query(`DROP INDEX "public"."idx_user_emails_user"`);
        await queryRunner.query(`DROP INDEX "public"."uq_user_emails_primary"`);
        await queryRunner.query(`DROP INDEX "public"."uq_user_emails_email"`);
        await queryRunner.query(`DROP TABLE "user_emails"`);
    }

}
