import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The video half of a client's identity.
 *
 * Added to organization_branding rather than to a table of its own: an agency's
 * client has one identity, and a logo that lives in two places is a logo that
 * gets changed in one of them.
 */
export class AddVideoBrandKit1775540000000 implements MigrationInterface {
  name = 'AddVideoBrandKit1775540000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // IF NOT EXISTS throughout: this migration has to be safe to re-run against
    // a database that was already brought forward by hand.
    await queryRunner.query(`
      ALTER TABLE "organization_branding"
        ADD COLUMN IF NOT EXISTS "video_logo_url" text,
        ADD COLUMN IF NOT EXISTS "video_logo_position" character varying(12) NOT NULL DEFAULT 'none',
        ADD COLUMN IF NOT EXISTS "video_logo_opacity" integer NOT NULL DEFAULT 85,
        ADD COLUMN IF NOT EXISTS "video_font" character varying(32),
        ADD COLUMN IF NOT EXISTS "video_text_color" character varying(20),
        ADD COLUMN IF NOT EXISTS "video_caption_background" character varying(20),
        ADD COLUMN IF NOT EXISTS "video_cta" character varying(120),
        ADD COLUMN IF NOT EXISTS "video_outro_enabled" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "video_outro_seconds" numeric(4,1) NOT NULL DEFAULT 2
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "organization_branding"
        DROP COLUMN IF EXISTS "video_logo_url",
        DROP COLUMN IF EXISTS "video_logo_position",
        DROP COLUMN IF EXISTS "video_logo_opacity",
        DROP COLUMN IF EXISTS "video_font",
        DROP COLUMN IF EXISTS "video_text_color",
        DROP COLUMN IF EXISTS "video_caption_background",
        DROP COLUMN IF EXISTS "video_cta",
        DROP COLUMN IF EXISTS "video_outro_enabled",
        DROP COLUMN IF EXISTS "video_outro_seconds"
    `);
  }
}
