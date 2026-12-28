import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Inbox leads: potential customers saved from conversations (by hand, or
 * automatically when a customer shares an email address or phone number).
 * One lead per conversation; deleting the conversation keeps the lead.
 */
export class InboxLeads1775800100000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "inbox_leads" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "thread_id" uuid,
        "name" character varying(200) NOT NULL,
        "email" character varying(320),
        "phone" character varying(40),
        "company" character varying(200),
        "platform" character varying(40),
        "channel" character varying(20),
        "avatar_url" character varying(1000),
        "status" character varying(20) NOT NULL DEFAULT 'new',
        "source" character varying(10) NOT NULL DEFAULT 'manual',
        "value" numeric(12,2),
        "currency" character varying(3),
        "notes" text,
        "tags" jsonb NOT NULL DEFAULT '[]',
        "assigned_to_user_id" uuid,
        "created_by_user_id" uuid,
        "last_contact_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_inbox_leads" PRIMARY KEY ("id"),
        CONSTRAINT "FK_inbox_leads_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_inbox_leads_thread" FOREIGN KEY ("thread_id")
          REFERENCES "inbox_threads"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_inbox_leads_assignee" FOREIGN KEY ("assigned_to_user_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_inbox_leads_org_status" ON "inbox_leads" ("organization_id", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_inbox_leads_org_created" ON "inbox_leads" ("organization_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_inbox_leads_thread" ON "inbox_leads" ("thread_id") WHERE "thread_id" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "inbox_leads"`);
  }
}
