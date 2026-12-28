import { MigrationInterface, QueryRunner } from 'typeorm';

/** Discord servers can be connected as social accounts. */
export class AddDiscordPlatform1775787000000 implements MigrationInterface {
  name = 'AddDiscordPlatform1775787000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TYPE "public"."social_accounts_platform_enum" ADD VALUE IF NOT EXISTS 'discord'`);
  }

  public async down(): Promise<void> {
    // Postgres cannot drop a value from an enum; a stray value is harmless.
  }
}
