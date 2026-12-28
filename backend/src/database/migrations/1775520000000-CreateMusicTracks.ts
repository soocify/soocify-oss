import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A library of music to put behind a generated video.
 *
 * Whoever is making the post chooses the track, so the tracks have to exist as rows
 * rather than as a constant in the code: a platform-curated set everyone can use
 * (organization_id null), plus anything an organization uploads for itself.
 *
 * `license` and `attribution` are columns rather than notes in a README because the
 * question they answer — may we publish this, and must we credit anyone — comes up at
 * the moment somebody picks a track, months after whoever added it has forgotten.
 *
 * Nothing is seeded here. A track has to be listened to and its licence read before it
 * goes in front of an audience, and a migration is the wrong place to make that call.
 */
export class CreateMusicTracks1775520000000 implements MigrationInterface {
  name = 'CreateMusicTracks1775520000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "music_tracks" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "organization_id" uuid,
        "title" character varying(160) NOT NULL,
        "artist" character varying(160),
        "url" text NOT NULL,
        "duration_seconds" integer,
        "mood" character varying(60),
        "license" character varying(120) NOT NULL,
        "attribution" text,
        "source_url" text,
        "is_active" boolean NOT NULL DEFAULT true,
        "uploaded_by_user_id" uuid,
        CONSTRAINT "PK_music_tracks" PRIMARY KEY ("id"),
        CONSTRAINT "FK_music_tracks_organization" FOREIGN KEY ("organization_id")
          REFERENCES "organizations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_music_tracks_uploaded_by" FOREIGN KEY ("uploaded_by_user_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "music_tracks"."organization_id" IS
        'Null for the platform-curated library every organization can use; set for a track an organization uploaded for itself.'
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "music_tracks"."license" IS
        'The terms this track may be published under, e.g. "Pixabay Content License". Recorded because the question is asked at selection time, long after it was added.'
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN "music_tracks"."attribution" IS
        'Credit that must appear wherever the track is used, when its licence requires one. Null when none is required.'
    `);

    // The picker reads exactly this: the platform library plus this organization's own.
    await queryRunner.query(`
      CREATE INDEX "idx_music_tracks_available"
        ON "music_tracks" ("organization_id", "is_active")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "music_tracks"`);
  }
}
