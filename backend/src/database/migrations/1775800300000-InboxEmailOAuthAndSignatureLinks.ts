import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds Microsoft OAuth 2.0 (2-way XOAUTH2 IMAP/SMTP) and structured social signature
 * links (`signature_links`) to `inbox_email_accounts`.
 */
export class InboxEmailOAuthAndSignatureLinks1775800300000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" ADD COLUMN IF NOT EXISTS "auth_type" character varying(32) NOT NULL DEFAULT 'password'`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" ADD COLUMN IF NOT EXISTS "oauth_access_token" text`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" ADD COLUMN IF NOT EXISTS "oauth_refresh_token" text`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" ADD COLUMN IF NOT EXISTS "oauth_token_expires_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" ADD COLUMN IF NOT EXISTS "oauth_tenant" character varying(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" ADD COLUMN IF NOT EXISTS "signature_links" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" ALTER COLUMN "imap_password" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" ALTER COLUMN "smtp_password" DROP NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "inbox_email_accounts" SET "imap_password" = '' WHERE "imap_password" IS NULL`,
    );
    await queryRunner.query(
      `UPDATE "inbox_email_accounts" SET "smtp_password" = '' WHERE "smtp_password" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" ALTER COLUMN "smtp_password" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" ALTER COLUMN "imap_password" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" DROP COLUMN IF EXISTS "signature_links"`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" DROP COLUMN IF EXISTS "oauth_tenant"`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" DROP COLUMN IF EXISTS "oauth_token_expires_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" DROP COLUMN IF EXISTS "oauth_refresh_token"`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" DROP COLUMN IF EXISTS "oauth_access_token"`,
    );
    await queryRunner.query(
      `ALTER TABLE "inbox_email_accounts" DROP COLUMN IF EXISTS "auth_type"`,
    );
  }
}
