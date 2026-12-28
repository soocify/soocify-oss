import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * AI content generation: the parameters a brand sets once, and a record of
 * every generation made against them.
 *
 * Generations are kept even when they fail, because a customer asking why their
 * credits moved needs an answer that does not depend on logs.
 */
export class CreateAiGeneration1775580000000 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "ai_content_profiles" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "organization_id" uuid NOT NULL,
                "brand_voice" text,
                "audience" text,
                "industry" character varying(120),
                "website_url" text,
                "languages" jsonb NOT NULL DEFAULT '[]',
                "banned_words" jsonb NOT NULL DEFAULT '[]',
                "emoji_policy" character varying(20) NOT NULL DEFAULT 'sparing',
                "default_cta" character varying(200),
                "extra_context" text,
                "use_performance_signals" boolean NOT NULL DEFAULT true,
                "use_competitor_signals" boolean NOT NULL DEFAULT false,
                CONSTRAINT "PK_ai_content_profiles" PRIMARY KEY ("id"),
                CONSTRAINT "uq_ai_content_profiles_org" UNIQUE ("organization_id"),
                CONSTRAINT "FK_ai_content_profiles_org" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
            )
        `);

        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "ai_generations" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "organization_id" uuid NOT NULL,
                "user_id" uuid,
                "modality" character varying(10) NOT NULL,
                "status" character varying(16) NOT NULL,
                "prompt" text NOT NULL,
                "resolved_prompt" text,
                "params" jsonb NOT NULL DEFAULT '{}',
                "provider" character varying(60),
                "model" character varying(120),
                "credits_spent" numeric(10,2) NOT NULL DEFAULT 0,
                "prompt_tokens" integer,
                "completion_tokens" integer,
                "total_tokens" integer,
                "outputs" jsonb NOT NULL DEFAULT '[]',
                "error_message" text,
                "category_id" uuid,
                "platform" character varying(40),
                "duration_ms" integer,
                CONSTRAINT "PK_ai_generations" PRIMARY KEY ("id"),
                CONSTRAINT "FK_ai_generations_org" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
                CONSTRAINT "FK_ai_generations_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL
            )
        `);

        await queryRunner.query(`
            CREATE INDEX IF NOT EXISTS "idx_ai_generations_org_created"
                ON "ai_generations" ("organization_id", "created_at" DESC)
        `);

        // The free creator plan does not include generation; everything else does.
        await queryRunner.query(`
            UPDATE "subscription_plans"
               SET "capabilities" = COALESCE("capabilities", '{}'::jsonb) || '{"hasAiGeneration": false}'::jsonb
             WHERE "slug" = 'creator-free'
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "subscription_plans" SET "capabilities" = "capabilities" - 'hasAiGeneration'
             WHERE "slug" = 'creator-free'
        `);
        await queryRunner.query(`DROP INDEX IF EXISTS "idx_ai_generations_org_created"`);
        await queryRunner.query(`DROP TABLE IF EXISTS "ai_generations"`);
        await queryRunner.query(`DROP TABLE IF EXISTS "ai_content_profiles"`);
    }
}
