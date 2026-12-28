import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateCouponsTables1761696614061 implements MigrationInterface {
  name = 'CreateCouponsTables1761696614061';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Create coupons table
    await queryRunner.query(`
      CREATE TABLE "coupons" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "code" character varying(50) NOT NULL,
        "coupon_type" character varying NOT NULL,
        "status" character varying NOT NULL DEFAULT 'active',
        "description" text,
        "discount_type" character varying,
        "discount_value" decimal(10,2),
        "min_purchase_amount" decimal(10,2),
        "max_discount_amount" decimal(10,2),
        "credit_amount" decimal(10,2),
        "trial_plan_id" uuid,
        "trial_duration_months" integer,
        "max_uses" integer,
        "times_used" integer NOT NULL DEFAULT 0,
        "per_user_limit" integer,
        "valid_from" TIMESTAMP WITH TIME ZONE,
        "expires_at" TIMESTAMP WITH TIME ZONE,
        "is_active" boolean NOT NULL DEFAULT true,
        "applies_to_plans" jsonb,
        "applies_to_account_types" jsonb,
        "first_time_only" boolean NOT NULL DEFAULT false,
        "metadata" jsonb,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_coupons_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_coupons_code" UNIQUE ("code"),
        CONSTRAINT "FK_coupons_trial_plan" FOREIGN KEY ("trial_plan_id")
          REFERENCES "subscription_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE
      )
    `);

    // Create indexes for coupons table
    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_coupon_code" ON "coupons" ("code")
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_coupon_status" ON "coupons" ("status")
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_coupon_type" ON "coupons" ("coupon_type")
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_coupon_expires_at" ON "coupons" ("expires_at")
    `);

    // Create coupon_usage table
    await queryRunner.query(`
      CREATE TABLE "coupon_usage" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "coupon_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "user_id" uuid NOT NULL,
        "subscription_id" uuid,
        "discount_applied" decimal(10,2),
        "credit_awarded" decimal(10,2),
        "trial_granted" boolean NOT NULL DEFAULT false,
        "original_amount" decimal(10,2),
        "final_amount" decimal(10,2),
        "redeemed_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "metadata" jsonb,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_coupon_usage_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_coupon_usage_coupon" FOREIGN KEY ("coupon_id")
          REFERENCES "coupons"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "FK_coupon_usage_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "FK_coupon_usage_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "FK_coupon_usage_subscription" FOREIGN KEY ("subscription_id")
          REFERENCES "subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE
      )
    `);

    // Create indexes for coupon_usage table
    await queryRunner.query(`
      CREATE INDEX "idx_coupon_usage_coupon" ON "coupon_usage" ("coupon_id")
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_coupon_usage_organization" ON "coupon_usage" ("organization_id")
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_coupon_usage_user" ON "coupon_usage" ("user_id")
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_coupon_usage_redeemed_at" ON "coupon_usage" ("redeemed_at")
    `);

    // Add comments for documentation
    await queryRunner.query(`
      COMMENT ON TABLE "coupons" IS 'Stores promotional coupons for discounts, credits, and trial plans'
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "coupons"."coupon_type" IS 'Type of coupon: discount, credit, or trial'
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "coupons"."discount_type" IS 'For discount coupons: percentage or fixed amount'
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "coupons"."applies_to_account_types" IS 'Array of account types (company, agency) this coupon applies to'
    `);

    await queryRunner.query(`
      COMMENT ON TABLE "coupon_usage" IS 'Tracks coupon redemptions and their outcomes'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Drop coupon_usage table
    await queryRunner.query(`DROP INDEX "public"."idx_coupon_usage_redeemed_at"`);
    await queryRunner.query(`DROP INDEX "public"."idx_coupon_usage_user"`);
    await queryRunner.query(`DROP INDEX "public"."idx_coupon_usage_organization"`);
    await queryRunner.query(`DROP INDEX "public"."idx_coupon_usage_coupon"`);
    await queryRunner.query(`DROP TABLE "coupon_usage"`);

    // Drop coupons table
    await queryRunner.query(`DROP INDEX "public"."idx_coupon_expires_at"`);
    await queryRunner.query(`DROP INDEX "public"."idx_coupon_type"`);
    await queryRunner.query(`DROP INDEX "public"."idx_coupon_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_coupon_code"`);
    await queryRunner.query(`DROP TABLE "coupons"`);
  }
}
