import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Add WhatsApp Business as a connectable platform.
 *
 * It is a conversation channel rather than a feed — nothing is published to it —
 * but it shares the social_accounts row shape, so the phone number connects like
 * any other account and its messages land in the same inbox.
 *
 * Postgres cannot remove a value from an enum, so `down` leaves the value in
 * place after clearing the rows that use it. That is harmless: an unused enum
 * value costs nothing.
 */
export class AddWhatsAppPlatform1775509000000 implements MigrationInterface {
  name = 'AddWhatsAppPlatform1775509000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TYPE "public"."social_accounts_platform_enum" ADD VALUE IF NOT EXISTS 'whatsapp'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "social_accounts" WHERE "platform" = 'whatsapp'`);
  }
}
