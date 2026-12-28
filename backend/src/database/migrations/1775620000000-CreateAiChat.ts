import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Conversations with the assistant, and the actions it wants to take.
 *
 * Pending actions are a table rather than something held in memory because a
 * confirmation has to outlive the request that proposed it, and because "what
 * did it ask to do, and who agreed" is a question worth being able to answer
 * later.
 */
export class CreateAiChat1775620000000 implements MigrationInterface {
  name = 'CreateAiChat1775620000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ai_conversations" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "user_id" uuid,
        "title" character varying(200),
        CONSTRAINT "PK_ai_conversations" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ai_conversations_org" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_ai_conversations_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_ai_conversations_org_user"
        ON "ai_conversations" ("organization_id", "user_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ai_messages" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "conversation_id" uuid NOT NULL,
        "role" character varying(16) NOT NULL,
        "content" text,
        "tool_calls" jsonb,
        "tool_call_id" character varying(80),
        CONSTRAINT "PK_ai_messages" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ai_messages_conversation" FOREIGN KEY ("conversation_id") REFERENCES "ai_conversations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_ai_messages_conversation"
        ON "ai_messages" ("conversation_id", "created_at")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "ai_pending_actions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "conversation_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "user_id" uuid,
        "tool" character varying(60) NOT NULL,
        "args" jsonb NOT NULL,
        "summary" text NOT NULL,
        "status" character varying(16) NOT NULL DEFAULT 'pending',
        "result" jsonb,
        "error_message" text,
        "decided_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_ai_pending_actions" PRIMARY KEY ("id"),
        CONSTRAINT "FK_ai_pending_actions_conversation" FOREIGN KEY ("conversation_id") REFERENCES "ai_conversations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_ai_pending_actions_org" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_ai_pending_actions_conversation"
        ON "ai_pending_actions" ("conversation_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "ai_pending_actions"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "ai_messages"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "ai_conversations"`);
  }
}
