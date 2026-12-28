import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * White-labelling: what an organization's Soocify is called, and how its email
 * signs itself.
 *
 * Mostly a promise to the customer's own customers — an agency sending an
 * approval request wants it to arrive from the agency. Sending as someone else's
 * domain has to be earned, so the address and the custom domain each carry a
 * verified flag and are ignored until it is set.
 */
export class CreateOrganizationBranding1775522000000 implements MigrationInterface {
  name = 'CreateOrganizationBranding1775522000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "organization_branding" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid NOT NULL,
        "product_name" character varying(120),
        "logo_url" text,
        "primary_color" character varying(20),
        "accent_color" character varying(20),
        "email_from_name" character varying(120),
        "email_from_address" character varying(255),
        "email_domain_verified" boolean NOT NULL DEFAULT false,
        "email_footer" text,
        "custom_domain" character varying(255),
        "custom_domain_verified" boolean NOT NULL DEFAULT false,
        "hide_platform_branding" boolean NOT NULL DEFAULT false,
        CONSTRAINT "PK_organization_branding" PRIMARY KEY ("id"),
        CONSTRAINT "uq_organization_branding_organization" UNIQUE ("organization_id"),
        CONSTRAINT "fk_organization_branding_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE
      )
    `);

    // Looked up by hostname when someone reaches the app on a customer's own
    // domain and the client does not yet know whose branding to wear.
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_organization_branding_domain"
      ON "organization_branding" ("custom_domain")
      WHERE "custom_domain" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "organization_branding"`);
  }
}
